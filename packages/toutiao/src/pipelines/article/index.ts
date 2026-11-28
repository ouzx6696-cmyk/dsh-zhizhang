import fs from "node:fs/promises";
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { atomicWrite, readJson, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { loadProfile } from "@zhizhang/core/methods";
import { isAppError } from "@zhizhang/core/errors";
import {
  buildDeliveryMarker,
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
import { buildDraftStage, buildFactsStage, buildPlanStage, buildPolishStage } from "./stages.js";

export * from "./schemas.js";
export * from "./rules.js";

const DEFAULT_PROFILES_ROOT = path.resolve(import.meta.dirname, "../../../profiles");
const DEFAULT_ARTICLE_BUDGET = 12_000;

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
      budget: env.budget,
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
    const bridge = createRulesBridge({ signal: runner.signal });
    const inputBudget = ctx.budget?.inputBudget ?? DEFAULT_ARTICLE_BUDGET;

    // 1. source: 登记/读取素材来源
    const sourceData = await runner.local("source", async () => {
      const sourcesDir = path.join(articleDir, "sources");
      await fs.mkdir(sourcesDir, { recursive: true });
      if (req.sourceText?.trim()) {
        await registerSource(
          articleDir,
          "source-1",
          req.sourceKind ?? "paste",
          req.sourceText,
          clock.iso(),
          lock,
        );
      }
      const entries = await fs.readdir(sourcesDir).catch(() => []);
      const txtFiles = entries.filter((name) => name.endsWith(".txt")).sort();
      const contents = await Promise.all(
        txtFiles.map(async (file) => {
          const text = (await readTextIfExists(path.join(sourcesDir, file))) ?? "";
          return { id: file.replace(/\.txt$/, ""), text, hash: sha256(text) };
        }),
      );
      return {
        sources: contents,
        combinedText: contents.map((c) => `[${c.id}]\n${c.text}`).join("\n\n"),
      };
    });

    const limits = await runner.local("rules-limits", () => bridge.limits());
    const stylesCatalog = await runner.local("rules-styles", () => bridge.styles());
    const activeLine = req.line ?? (req.driver === "故事型" ? "故事线" : "资讯线");
    const lineStyles = stylesCatalog.byLine[activeLine];
    const openingPool = lineStyles?.openings.length
      ? lineStyles.openings
      : stylesCatalog.allOpenings;
    const endingPool = lineStyles?.endings.length ? lineStyles.endings : stylesCatalog.allEndings;
    const rotated = pickRotatedStyles(
      req.recentOpenings,
      req.recentEndings,
      openingPool,
      endingPool,
    );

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
      inputBudget,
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
        sourceText: sourceData.combinedText,
        cardPath,
        limits,
        motifs: s3Motifs,
        recommendedOpening: rotated.openingStyle,
        recommendedEnding: rotated.endingStyle,
        recentOpenings: req.recentOpenings ?? [],
        recentEndings: req.recentEndings ?? [],
        checkCard: (p) => bridge.checkCard(p),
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
          id: "article-card",
          text: `【立项卡】\n${JSON.stringify(card)}`,
          reason: "立项卡核心约束",
          kind: "plan",
        },
        {
          id: "article-sources",
          text: sourceData.combinedText,
          reason: "登记素材快照",
          kind: "source",
        },
      ],
      inputBudget,
    );

    // 3. draft（默认单轨直出；多切角对比时差异化扇出并保留备选稿）
    const totalBranches = req.draftCount ?? 1;
    const draftCandidates = await runner.fanOut(
      buildDraftStage({
        card,
        title: titleMatrix.main,
        blueprint,
        sourceText: sourceData.combinedText,
      }),
      cardPacket,
    );
    const selected = await runner.local("draft-select", async () =>
      selectBestDraftCandidate(draftCandidates, titleMatrix.main.text, blueprint),
    );
    ctx.state.selectedDraftIndex = selected.index;
    const initialDraft = selected.draft;
    const alternateDrafts =
      draftCandidates.length > 1
        ? draftCandidates
            .map((draft, idx) => ({
              idx,
              label: articleRouteForBranch(idx, totalBranches)?.label ?? `方案 ${idx + 1}`,
              draft,
            }))
            .filter((item) => item.idx !== selected.index)
            .map(({ label, draft }) => ({ label, draft }))
        : undefined;

    // 4. claims + 条件 facts（仅有可核验断言且存在素材时才触发）
    const claimCandidates = await runner.local("claims", async () =>
      extractClaimCandidates(initialDraft),
    );
    const sourceHashMap = new Map(sourceData.sources.map((s) => [s.id, s.hash]));
    const runFacts = async (stepId: string, list: ClaimCandidate[]): Promise<ClaimCandidate[]> => {
      if (list.length === 0 || sourceData.sources.length === 0) return list;
      return runner.stage(
        buildFactsStage(stepId, list, sourceData.combinedText, sourceData.sources),
        sourcePacket,
      );
    };
    let verifiedClaims = await runFacts("facts", claimCandidates);

    // 5. 本地纯 TS 质检（先检再决定是否需要精修）
    const runQaOnText = async (stepId: string, text: string): Promise<QaCheckResult> => {
      return runner.local(stepId, async () => {
        const qaDir = path.join(articleDir, ".tmp");
        const qaFile = path.join(qaDir, `${ctx.runId}.${stepId}.md`);
        await atomicWrite(qaFile, text);
        try {
          return await bridge.qa({
            file: qaFile,
            card: cardPath,
            ledger: req.ledgerPath,
            mode: limits.genres.includes(req.genre) ? undefined : "long",
            articleId: req.articleId,
          });
        } finally {
          await fs.rm(qaFile, { force: true }).catch(() => undefined);
        }
      });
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
    const passScore = limits.pass_score;
    const unsupportedNow = () => verifiedClaims.filter((c) => c.status === "unsupported");

    // 6. 条件单轮合并红笔精修：已过线且无错误事实则直接跳过；否则 1 轮合并修订 + 仅硬闸残留时补 1 轮
    const needsPolish =
      !(qaResult.overall >= passScore && qaResult.passed) || unsupportedNow().length > 0;
    if (needsPolish) {
      currentDraft = await runner.stage(
        buildPolishStage({
          draft: currentDraft,
          card,
          qa: qaResult,
          unsupportedClaims: unsupportedNow(),
          round: 1,
        }),
        cardPacket,
      );
      await verifyRevision(currentDraft, "polish");
      qaResult = await runQaOnText("qa-recheck-1", currentDraft);

      if (qaResult.hard_gates.length > 0) {
        currentDraft = await runner.stage(
          buildPolishStage({
            draft: currentDraft,
            card,
            qa: qaResult,
            unsupportedClaims: unsupportedNow(),
            round: 2,
          }),
          cardPacket,
        );
        await verifyRevision(currentDraft, "polish-hardgate");
        qaResult = await runQaOnText("qa-recheck-2", currentDraft);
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
    const draftPath = path.join(ctx.target.path, "drafts", `rev-${ctx.runId}.md`);
    const marker = path.join(ctx.target.path, "drafts", `${ctx.runId}.marker.json`);
    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(res.draft),
        summary: "已幂等交付",
      };
    }
    const content = res.draft.startsWith("# ") ? res.draft : `# ${res.title}\n\n${res.draft}`;
    await atomicWrite(draftPath, content);
    const deliveredPaths = [draftPath];

    if (res.alternateDrafts && res.alternateDrafts.length > 0) {
      for (let i = 0; i < res.alternateDrafts.length; i++) {
        const alt = res.alternateDrafts[i];
        const altPath = path.join(ctx.target.path, "drafts", `rev-${ctx.runId}-alt-${i + 1}.md`);
        const altContent = alt.draft.startsWith("# ")
          ? alt.draft
          : `# ${res.title}（${alt.label}）\n\n${alt.draft}`;
        await atomicWrite(altPath, altContent);
        deliveredPaths.push(altPath);
      }
    }

    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, res.draft));

    const meta = await readJson(path.join(ctx.target.path, "meta.json"), ArticleMetaSchema);
    if (meta && (meta.status === "初稿待改" || meta.status === "验收退回")) {
      await transitionArticleStatus(ctx.target.path, "待验收", clock.iso(), lock);
    }

    const altNote = res.alternateDrafts?.length
      ? `，另存 ${res.alternateDrafts.length} 份对比切角`
      : "";
    return {
      runId: ctx.runId,
      deliveredPaths,
      contentHash: sha256(res.draft),
      summary: `已生成待验收草稿「${res.title}」（QA ${res.qa.overall} 分${altNote}）`,
    };
  },
  async recover(record, ctx) {
    const marker = path.join(ctx.target.path, "drafts", `${record.id}.marker.json`);
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
});
