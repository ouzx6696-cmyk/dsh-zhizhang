/**
 * 今日头条暂存写入与提案原子工具（4 个）：
 * tt_plan_stage / tt_draft_stage / tt_patch_propose / tt_propose_mutation
 */
import { contentRevision } from "@zhizhang/core/fs";
import crypto from "node:crypto";
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  readJson,
  readTextIfExists,
  resolveResourcePathAsync,
} from "@zhizhang/core/fs";
import { defaultLockService } from "@zhizhang/core/lock";
import { arr, bool, desc, lit, obj, opt, record, str, type Infer } from "@zhizhang/core/schema";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import {
  assertWorkspaceWritable,
  defineTool,
  type ToolCtx,
  type ToolDefinition,
} from "@zhizhang/core/tool";
import { guardDelivery } from "../commands/article.js";
import { validateTitleMatrix } from "../domain/article-rules.js";
import { ARTICLE_STATUSES } from "../domain/status.js";
import { createRulesBridge } from "../rules/bridge.js";
import { GENRE_MODE, PASS_SCORE, TITLE_MAX } from "../rules/constants.js";
import {
  ArticleMetaSchema,
  listDraftFiles,
  readLatestDraftFile,
  transitionArticleStatus,
} from "../storage/articles.js";

const TtPlanStageArgs = obj({
  card: desc(
    record((v: unknown) => v),
    "结构化立项卡 JSON 对象",
  ),
  titles: desc(
    opt(arr(obj({ text: str({ min: 1 }), motif: str({ min: 1 }) }), { max: 20 })),
    `候选标题矩阵（≥5 条且 ≤${TITLE_MAX} 字）`,
  ),
  chosenTitle: desc(opt(str({ min: 1, max: 60 })), "推荐主标题"),
});

const TtDraftStageArgs = obj({
  title: desc(str({ min: 1, max: 60 }), `文章标题（≤${TITLE_MAX} 字）`),
  body: desc(str({ min: 50, max: 60_000 }), "完整文章草稿正文"),
  alternateLabel: desc(opt(str({ min: 1, max: 40 })), "若为双切角备选稿，传入切角标签"),
  setAwaitingAccept: desc(opt(bool), "写完达标后是否自动流转到待验收，默认 true"),
});

const TtPatchProposeArgs = obj({
  quote: desc(str({ min: 1, max: 4000 }), "最新草稿中逐字存在的精确原句"),
  replacement: desc(str({ max: 6000 }), "建议替换后的文本（原地红删绿增，不直写磁盘）"),
  rationale: desc(str({ min: 1, max: 500 }), "修改理由"),
});

const TtProposeMutationArgs = obj({
  kind: desc(
    lit("source.register", "article.transition", "article.deliver"),
    "正式变更类型：source.register(登记来源)/article.transition(推进状态)/article.deliver(验收交稿并同步台账)",
  ),
  sourceId: desc(opt(str({ min: 1, max: 60 })), "kind=source.register 来源 ID"),
  title: desc(opt(str({ min: 1, max: 120 })), "来源或文章标题"),
  sourceKind: desc(opt(lit("paste", "file", "classic")), "来源类型，默认 paste"),
  content: desc(opt(str({ min: 1, max: 200_000 })), "待登记来源原文或交稿正文"),
  toStatus: desc(opt(lit(...ARTICLE_STATUSES)), "kind=article.transition 目标状态"),
});

function nextDraftSeq(files: readonly { file: string }[]): string {
  let maxSeq = 0;
  for (const entry of files) {
    const m = /^draft-(\d+)/.exec(entry.file);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return String(maxSeq + 1).padStart(3, "0");
}

function splitMarkdownHeading(raw: string): { title: string; body: string } {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  const match = /^#\s+([^\n]+)\n+([\s\S]*)$/.exec(normalized);
  if (match) return { title: match[1].trim(), body: match[2].trim() };
  return { title: "", body: normalized };
}

export function toutiaoStageTools(articleDir: string): ToolDefinition[] {
  const toutiaoRoot = path.dirname(articleDir);
  const articleId = path.basename(articleDir);

  const ttPlanStageTool = defineTool({
    name: "tt_plan_stage",
    writesWorkspace: true,
    description: "写入并校验头条立项卡（card.json）与标题矩阵，返回纯 TS 规则校验结果。",
    params: TtPlanStageArgs,
    roles: ["lead", "planner"],
    async run(args: Infer<typeof TtPlanStageArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const clock = ctx.clock ?? systemClock;
      const lock = ctx.lock ?? defaultLockService;
      const bridge = createRulesBridge({ lock });
      const check = bridge.checkCardData(args.card);
      let titleMatrixCheck:
        | { ok: true; validCount: number; dropped: string[] }
        | { ok: false; error: string }
        | undefined;
      if (args.titles && args.titles.length > 0) {
        try {
          const validated = validateTitleMatrix(args.titles, TITLE_MAX);
          titleMatrixCheck = {
            ok: true,
            validCount: validated.valid.length,
            dropped: validated.dropped,
          };
        } catch (err) {
          titleMatrixCheck = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
      const chosenTitle =
        args.chosenTitle?.trim() ||
        (typeof args.card["主标题"] === "string" ? args.card["主标题"].trim() : "") ||
        undefined;

      return lock.write({ kind: "article", path: articleDir }, async () => {
        await guardDelivery(articleDir);
        const metaPath = path.join(articleDir, "meta.json");
        const meta = await readJson(metaPath, ArticleMetaSchema);
        if (meta?.status === "已交稿") {
          throw new AppError("gate.denied", "文章已交稿并锁定，不可再修改立项卡或标题矩阵");
        }
        if (titleMatrixCheck?.ok === false) {
          return {
            saved: false,
            check,
            titleMatrixCheck,
            chosenTitle: chosenTitle ?? null,
          };
        }

        await atomicWrite(path.join(articleDir, "card.json"), JSON.stringify(args.card, null, 2));
        if (args.titles && args.titles.length > 0) {
          await atomicWrite(
            path.join(articleDir, "titles.json"),
            JSON.stringify({ chosenTitle, titles: args.titles }, null, 2),
          );
        }
        if (chosenTitle && meta && meta.chosenTitle !== chosenTitle) {
          await atomicWrite(metaPath, JSON.stringify({ ...meta, chosenTitle }, null, 2));
        }
        if (meta?.status === "已验收") {
          await transitionArticleStatus(articleDir, "初稿待改", clock.iso(), lock, {
            acceptedRevision: null,
          });
        }

        ctx.host?.notifyWorkspaceChanged("article");
        return {
          saved: true,
          check,
          ...(titleMatrixCheck ? { titleMatrixCheck } : {}),
          chosenTitle: chosenTitle ?? null,
        };
      });
    },
  });

  const ttDraftStageTool = defineTool({
    name: "tt_draft_stage",
    writesWorkspace: true,
    description: `将起草或精修后的头条正文写入版本化草稿文件（drafts/），自动运行纯内存规则质检（≥${PASS_SCORE}分/零硬闸）并保存 qa-report.json。`,
    params: TtDraftStageArgs,
    roles: ["lead", "drafter"],
    async run(args: Infer<typeof TtDraftStageArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const clock = ctx.clock ?? systemClock;
      const lock = ctx.lock ?? defaultLockService;

      return lock.write({ kind: "article", path: articleDir }, async () => {
        await guardDelivery(articleDir);
        const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
        if (meta?.status === "已交稿") {
          throw new AppError("gate.denied", "文章已交稿并锁定，不可再写入新草稿");
        }
        const existing = await listDraftFiles(articleDir);
        const seq = nextDraftSeq(existing);
        const fileName = args.alternateLabel
          ? `draft-${seq}-alt-${crypto.randomBytes(2).toString("hex")}.md`
          : `draft-${seq}.md`;
        const fullText = args.body.trimStart().startsWith("# ")
          ? args.body.trim()
          : `# ${args.title.trim()}\n\n${args.body.trim()}`;
        await atomicWrite(
          await resolveResourcePathAsync(articleDir, "drafts", fileName),
          `${fullText}\n`,
        );

        const bridge = createRulesBridge({ lock });
        const cardExists =
          (await readTextIfExists(path.join(articleDir, "card.json"))) !== undefined;
        const resolvedMode = meta ? (GENRE_MODE[meta.genre] ?? "long") : "long";
        const qa = await bridge.qa({
          text: fullText,
          ...(cardExists ? { card: path.join(articleDir, "card.json") } : {}),
          ledger: path.join(toutiaoRoot, "ledger.csv"),
          mode: resolvedMode,
          articleId,
        });

        if (!args.alternateLabel) {
          await atomicWrite(path.join(articleDir, "qa-report.json"), JSON.stringify(qa, null, 2));
          if (meta?.status === "已验收") {
            await transitionArticleStatus(articleDir, "初稿待改", clock.iso(), lock, {
              acceptedRevision: null,
            });
          } else if (
            args.setAwaitingAccept !== false &&
            qa.ok &&
            qa.passed &&
            qa.hard_gates.length === 0 &&
            meta &&
            (meta.status === "初稿待改" || meta.status === "验收退回")
          ) {
            await transitionArticleStatus(articleDir, "待验收", clock.iso(), lock, {
              acceptedRevision: null,
            });
          }
        }

        ctx.host?.stageArtifact({
          kind: "draft",
          id: fileName,
          articleId,
          title: args.title.trim(),
          summary: qa.ok
            ? `质检 ${qa.overall} 分 · ${qa.passed ? "达标" : `硬闸 ${qa.hard_gates.length} 项`}`
            : "草稿已写入",
          ...(args.alternateLabel ? { routeLabel: args.alternateLabel } : {}),
        });
        ctx.host?.notifyWorkspaceChanged("draft");
        return { staged: true, file: fileName, title: args.title.trim(), qa };
      });
    },
  });

  const ttPatchProposeTool = defineTool({
    name: "tt_patch_propose",
    description: "针对最新头条草稿中逐字定位的一处片段推送原地红删绿增局部修改建议。",
    params: TtPatchProposeArgs,
    roles: ["lead"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof TtPatchProposeArgs>, ctx: ToolCtx) {
      if (!ctx.host) throw new AppError("gate.denied", "当前会话不支持推送局部改写建议");
      const drafts = await listDraftFiles(articleDir);
      const latest = drafts[0]?.file;
      if (!latest) throw new AppError("input.not_found", "这篇文章还没有草稿");
      const body =
        (await readTextIfExists(await resolveResourcePathAsync(articleDir, "drafts", latest))) ??
        "";
      const located =
        body.includes(args.quote) || hasNormalizedQuote(normalizeQuoteWhitespace(body), args.quote);
      if (!located) {
        throw new AppError("input.not_found", "无法在最新草稿中定位所引原句，请先读取草稿原文");
      }
      ctx.host.suggestPatch({
        articleId,
        quote: args.quote,
        replacement: args.replacement,
        rationale: args.rationale,
      });
      return { suggested: true, articleId, file: latest };
    },
  });

  const ttProposeMutationTool = defineTool({
    name: "tt_propose_mutation",
    description: "生成头条来源登记、状态流转或交稿单生成确认卡（零直接写盘，由作者一键确认）。",
    params: TtProposeMutationArgs,
    roles: ["lead", "extractor"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof TtProposeMutationArgs>) {
      const id = `prop-${crypto.randomUUID().slice(0, 12)}`;
      if (args.kind === "source.register") {
        const content = args.content?.trim() ?? "";
        if (!content) {
          throw new AppError("input.invalid", "source.register 需要 content", { field: "content" });
        }
        const sourceId = args.sourceId?.trim() || `src-${crypto.randomUUID().slice(0, 8)}`;
        const kind = args.sourceKind ?? "paste";
        const preview = content.length > 160 ? `${content.slice(0, 160)}…` : content;
        return {
          proposal: {
            id,
            kind: "toutiao.source",
            title: `登记来源：${args.title?.trim() || sourceId}`,
            summary: `${sourceId} · ${content.length} 字`,
            fields: [
              { label: "来源编号", value: sourceId },
              { label: "类型", value: kind },
              { label: "内容摘要", value: preview },
            ],
            payload: { sourceId, kind, content },
          },
        };
      }
      const latest = await readLatestDraftFile(articleDir);
      const expectedRevision = latest ? contentRevision(latest.text) : "";
      if (args.kind === "article.transition") {
        if (!args.toStatus) throw new AppError("input.invalid", "article.transition 需要 toStatus");
        return {
          proposal: {
            id,
            kind: "toutiao.transition",
            title: `推进文章状态 → ${args.toStatus}`,
            summary: `文章 ${articleId}`,
            fields: [{ label: "目标状态", value: args.toStatus }],
            payload: { to: args.toStatus, expectedRevision },
          },
        };
      }
      let resolvedTitle = args.title?.trim() ?? "";
      let resolvedBody = args.content?.trim() ?? "";
      if (!resolvedBody || !resolvedTitle) {
        if (latest) {
          const split = splitMarkdownHeading(latest.text);
          if (!resolvedTitle) resolvedTitle = split.title;
          if (!resolvedBody) resolvedBody = split.body;
        }
      }
      if (!resolvedTitle) {
        const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema).catch(
          () => undefined,
        );
        resolvedTitle = meta?.chosenTitle?.trim() || articleId;
      }
      if (!resolvedBody) {
        throw new AppError("input.invalid", "交稿前需要已有草稿正文或传入 content", {
          field: "content",
        });
      }
      return {
        proposal: {
          id,
          kind: "toutiao.deliver",
          title: `生成交稿单并同步台账：${resolvedTitle}`,
          summary: "确认后将校验立项卡、写入 ledger.csv、追加固定末句并锁定草稿",
          fields: [
            { label: "交稿标题", value: resolvedTitle },
            { label: "正文字数", value: `${resolvedBody.length} 字` },
          ],
          payload: { title: resolvedTitle, body: resolvedBody, expectedRevision },
        },
      };
    },
  });

  return [ttPlanStageTool, ttDraftStageTool, ttPatchProposeTool, ttProposeMutationTool].map(
    (t): ToolDefinition => t,
  );
}
