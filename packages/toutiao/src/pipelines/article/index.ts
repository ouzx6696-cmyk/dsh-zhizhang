import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { readJson, readTextIfExists } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { loadProfile } from "@zhizhang/core/methods";
import { AppError, isAppError } from "@zhizhang/core/errors";
import {
  definePipeline,
  isAlreadyDelivered,
  type DeliveryReceipt,
  type PipelineDefinition,
} from "@zhizhang/core/pipeline";
import { extractClaimCandidates, type ClaimCandidate } from "../../domain/claims.js";
import { parseMotifsFromS3 } from "../../domain/motifs.js";
import type { ArticleStatus } from "../../domain/status.js";
import { createRulesBridge, type QaCheckResult } from "../../rules/bridge.js";
import {
  ArticleMetaSchema,
  registerSource,
  transitionArticleStatus,
} from "../../storage/articles.js";
import {
  articleRouteForBranch,
  evaluateAntiGaming,
  filterChangedParagraphClaims,
  makeArticlePacket,
  pickRotatedStyles,
  resolveDraftTrack,
  selectBestDraftCandidate,
} from "./rules.js";
import {
  ArticlePipelineReq,
  type ArticlePipelineResult,
  type ArticlePipelineState,
  type ArticleReq,
} from "./schemas.js";
import {
  buildDraftStage,
  buildFactsStage,
  buildPlanStage,
  buildPolishStage,
  deliverArticleArtifacts,
  loadArticleSources,
} from "./stages.js";

export * from "./schemas.js";
export * from "./rules.js";

const DEFAULT_PROFILES_ROOT = path.resolve(import.meta.dirname, "../../../profiles");
const DEFAULT_ARTICLE_CONTEXT_TOKENS = 12_000;

function resolveProfileDir(req: ArticleReq): string {
  return (
    req.profileDir ||
    process.env.ZHIZHANG_TOUTIAO_PROFILE_DIR ||
    path.join(DEFAULT_PROFILES_ROOT, "default")
  );
}

export const articlePipeline: PipelineDefinition<
  ArticleReq,
  ArticlePipelineResult,
  ArticlePipelineState
> = definePipeline<ArticleReq, ArticlePipelineResult, ArticlePipelineState>({
  kind: "toutiao.article",
  request: ArticlePipelineReq,
  async context(target, req, env) {
    const clock = env.clock ?? systemClock;
    const lock = env.lock ?? createLockService(clock);
    const profileDir = resolveProfileDir(req);
    const profile =
      env.profile ??
      (await loadProfile(
        "toutiao",
        env.profileId || path.basename(profileDir),
        env.profileRoots ?? { builtinDir: path.dirname(profileDir) },
      ).catch((err: unknown) => {
        if (isAppError(err) && err.code === "input.not_found") return undefined;
        throw err;
      }));
    return {
      runId: `tt-${clock.now()}`,
      target,
      request: req,
      state: { draftTrack: resolveDraftTrack(req) },
      clock,
      lock,
      contextTokens: env.contextTokens,
      profileId: env.profileId,
      profile,
      profileRoots: env.profileRoots ?? { builtinDir: path.dirname(profileDir) },
    };
  },
  async run(runner, ctx): Promise<ArticlePipelineResult> {
    const req = ctx.request;
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const articleDir = ctx.target.path;
    const currentMeta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema).catch(
      () => undefined,
    );
    if (currentMeta?.status === "已交稿") {
      throw new AppError("gate.denied", "文章已交稿，已锁定不可再执行生成流水线");
    }
    const bridge = createRulesBridge({ signal: runner.signal, lock });
    const contextTokens = ctx.contextTokens ?? DEFAULT_ARTICLE_CONTEXT_TOKENS;

    // 1. source: 登记/读取素材来源
    const sourceData = await runner.local("source", async () =>
      loadArticleSources(articleDir, req, clock.iso(), (dir, id, kind, content, at) =>
        registerSource(dir, id, kind, content, at, lock),
      ),
    );

    const limits = await runner.local("rules-limits", () => bridge.limits());
    const stylesCatalog = await runner.local("rules-styles", () => bridge.styles());
    const activeLine = req.line ?? (req.driver === "故事型" ? "故事线" : "资讯线");
    let recentOpenings = req.recentOpenings;
    let recentEndings = req.recentEndings;
    if ((!recentOpenings || !recentEndings) && (req.ledgerPath || path.dirname(articleDir))) {
      const ledgerFile = req.ledgerPath ?? path.join(path.dirname(articleDir), "ledger.csv");
      const ledgerRes = await runner.local("ledger-styles", async () =>
        bridge.ledgerShow({ ledger: ledgerFile, last: 20 }),
      );
      if (ledgerRes.ok) {
        const sameLine = ledgerRes.rows.filter((r) => (r["内容线"] || "资讯线") === activeLine);
        if (!recentOpenings) {
          recentOpenings = sameLine.map((r) => r["开头式"] ?? "").filter(Boolean);
        }
        if (!recentEndings) {
          recentEndings = sameLine.map((r) => r["结尾式"] ?? "").filter(Boolean);
        }
      }
    }
    const lineStyles = stylesCatalog.byLine[activeLine];
    const openingPool = lineStyles?.openings.length
      ? lineStyles.openings
      : stylesCatalog.allOpenings;
    const endingPool = lineStyles?.endings.length ? lineStyles.endings : stylesCatalog.allEndings;
    const rotated = pickRotatedStyles(recentOpenings, recentEndings, openingPool, endingPool);

    const sourcePacket = makeArticlePacket(
      [
        {
          id: "article-meta",
          text: `体裁：${req.genre}；主驱动：${req.driver}${req.line ? `；内容线：${req.line}` : ""}`,
          reason: "文章定位与体裁约束",
          kind: "author",
        },
        {
          id: "article-sources",
          text: sourceData.combinedText,
          reason: "登记素材快照",
          kind: "source",
        },
      ],
      contextTokens,
    );

    // 2. plan: 立项卡 + 标题矩阵 + 结构蓝图 合并 1 次调用 + 本地硬校验
    const cardPath = path.join(articleDir, "card.json");
    const s3Text =
      ctx.profile?.files["s3-headline.md"] ??
      (await readTextIfExists(path.join(resolveProfileDir(req), "s3-headline.md"))) ??
      "";
    const s3Motifs = parseMotifsFromS3(s3Text);
    const plan = await runner.stage(
      buildPlanStage({
        req,
        cardPath,
        limits,
        motifs: s3Motifs,
        recommendedOpening: rotated.openingStyle,
        recommendedEnding: rotated.endingStyle,
        recentOpenings: recentOpenings ?? [],
        recentEndings: recentEndings ?? [],
        checkCardData: (c) => bridge.checkCardData(c),
      }),
      sourcePacket,
    );
    const { card, title: titleMatrix, blueprint } = plan;
    if (typeof card["垂类"] === "string") {
      ctx.state.vertical = card["垂类"];
    }

    const cardPacket = makeArticlePacket(
      [
        {
          id: "article-meta",
          text: `体裁：${req.genre}；主驱动：${req.driver}${req.line ? `；内容线：${req.line}` : ""}`,
          reason: "文章定位与体裁约束",
          kind: "author",
        },
        {
          id: "article-sources",
          text: sourceData.combinedText,
          reason: "登记素材快照",
          kind: "source",
        },
        {
          id: "article-card",
          text: `【立项卡】\n${JSON.stringify(card)}`,
          reason: "立项卡核心约束",
          kind: "plan",
        },
      ],
      contextTokens,
    );

    // 3. draft（默认单轨直出；多切角对比时差异化扇出并保留备选稿）
    const totalBranches = req.draftCount ?? 1;
    const isMicro = resolveDraftTrack(req) === "micro";
    const draftStage = buildDraftStage({
      card,
      title: titleMatrix.main,
      blueprint,
    });
    const draftEntries = runner.fanOutEntries
      ? await runner.fanOutEntries(draftStage, cardPacket)
      : (await runner.fanOut(draftStage, cardPacket)).map((value, branchIndex) => ({
          branchIndex,
          value,
        }));
    const draftCandidates = draftEntries.map((entry) => entry.value);
    const selected = await runner.local("draft-select", async () =>
      selectBestDraftCandidate(draftCandidates, titleMatrix.main.text, blueprint, { isMicro }),
    );
    ctx.state.selectedDraftIndex = draftEntries[selected.index]?.branchIndex ?? selected.index;
    const initialDraft = selected.draft;
    const alternateDrafts =
      draftEntries.length > 1
        ? draftEntries
            .filter((_, idx) => idx !== selected.index)
            .map((entry) => ({
              label:
                articleRouteForBranch(entry.branchIndex, totalBranches)?.label ??
                `方案 ${entry.branchIndex + 1}`,
              draft: entry.value,
            }))
        : undefined;

    // 4. claims + 条件 facts（仅有可核验断言且存在素材时才触发）
    const claimCandidates = await runner.local("claims", async () =>
      extractClaimCandidates(initialDraft),
    );
    const sourceHashMap = new Map(sourceData.sources.map((s) => [s.id, s.hash]));
    const runFacts = async (stepId: string, list: ClaimCandidate[]): Promise<ClaimCandidate[]> => {
      if (list.length === 0) return list;
      if (sourceData.sources.length === 0) {
        return list.map((c) => ({ ...c, status: "unlocated" as const }));
      }
      return runner.stage(buildFactsStage(stepId, list, sourceData.sources), sourcePacket);
    };
    let verifiedClaims = await runFacts("facts", claimCandidates);

    // 5. 本地纯 TS 质检（先检再决定是否需要精修）
    const runQaOnText = async (stepId: string, text: string): Promise<QaCheckResult> => {
      return runner.local(stepId, async () =>
        bridge.qa({
          text,
          card: cardPath,
          ledger: req.ledgerPath,
          mode: limits.genres.includes(req.genre) ? undefined : "long",
          articleId: req.articleId,
        }),
      );
    };

    const verifyRevision = async (text: string, stepId: string) => {
      const incremental = await runner.local(`${stepId}-claims`, async () =>
        filterChangedParagraphClaims(text, verifiedClaims, sourceHashMap),
      );
      const checked = await runFacts(`${stepId}-facts`, incremental.toVerify);
      verifiedClaims = [...incremental.reused, ...checked];
    };

    let currentDraft = initialDraft;
    let qaResult = await runQaOnText("qa", currentDraft);
    if (!qaResult.ok) {
      throw new AppError("model.output_invalid", qaResult.message || "质检执行失败", {
        code: qaResult.code,
      });
    }
    const passScore = limits.pass_score;
    const unsupportedNow = () => verifiedClaims.filter((c) => c.status === "unsupported");

    // 6. 条件单轮合并红笔精修：已过线且无错误事实则直接跳过；否则 1 轮合并修订 + 仅硬闸残留时补 1 轮
    const needsPolish =
      !(qaResult.overall >= passScore && qaResult.passed) || unsupportedNow().length > 0;
    if (needsPolish) {
      const applyPolishRound = async (round: number, stepSuffix: string) => {
        const beforeDraft = currentDraft;
        const beforeQa = qaResult;
        const beforeClaims = verifiedClaims;
        const beforeChars = beforeDraft.replace(/\s+/g, "").length;
        const candidateDraft = await runner.stage(
          buildPolishStage({
            draft: beforeDraft,
            isMicro,
            qa: beforeQa,
            unsupportedClaims: unsupportedNow(),
            round,
          }),
          cardPacket,
        );
        await verifyRevision(candidateDraft, stepSuffix);
        const nextQa = await runQaOnText(`qa-recheck-${round}`, candidateDraft);
        const nextChars = candidateDraft.replace(/\s+/g, "").length;
        const regressedChars = beforeChars >= 300 && nextChars < Math.floor(beforeChars * 0.65);
        const regressedScore =
          !nextQa.ok ||
          (beforeQa.passed && !nextQa.passed) ||
          nextQa.hard_gates.length > beforeQa.hard_gates.length ||
          (!nextQa.passed &&
            nextQa.hard_gates.length >= beforeQa.hard_gates.length &&
            nextQa.overall < beforeQa.overall);
        if (regressedChars || regressedScore) {
          currentDraft = beforeDraft;
          qaResult = beforeQa;
          verifiedClaims = beforeClaims;
          return false;
        }
        currentDraft = candidateDraft;
        qaResult = nextQa;
        return true;
      };

      await applyPolishRound(1, "polish");
      if (qaResult.hard_gates.length > 0) {
        await applyPolishRound(2, "polish-hardgate");
      }
    }

    // 7. antigaming: 统计口语标记/小标题增量提示
    const antigaming = await runner.local("antigaming", async () =>
      evaluateAntiGaming(initialDraft, currentDraft),
    );

    ctx.state.finalStatus = "待验收" satisfies ArticleStatus;
    return {
      articleId: req.articleId,
      title: titleMatrix.main.text,
      draft: currentDraft,
      ...(alternateDrafts && alternateDrafts.length > 0 ? { alternateDrafts } : {}),
      qa: qaResult,
      claims: verifiedClaims,
      antigaming,
      status: "待验收",
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    return lock.write({ kind: "article", path: ctx.target.path }, async () =>
      deliverArticleArtifacts({
        articleDir: ctx.target.path,
        runId: ctx.runId,
        isMicro: ctx.request.genre === "微头条",
        res,
        onDraftWritten: async () => {
          const meta = await readJson(path.join(ctx.target.path, "meta.json"), ArticleMetaSchema);
          if (
            meta &&
            (meta.status === "初稿待改" || meta.status === "验收退回" || meta.status === "已验收")
          ) {
            await transitionArticleStatus(ctx.target.path, "待验收", clock.iso(), lock, {
              acceptedRevision: null,
            });
          }
        },
      }),
    );
  },
  async recover(record, ctx) {
    const marker = path.join(ctx.target.path, "drafts", `${record.id}.marker.json`);
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
});
