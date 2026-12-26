import { recordContext } from "./context-ticket.js";
/**
 * 番茄长篇检索与上下文构建只读原子工具（2 个，readonly: true）：
 * work_search / context_build
 */
import path from "node:path";
import { renderContextPacket } from "@zhizhang/core/agent";
import { searchChapterIndex } from "../storage/chapter-index.js";
import { bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { clipText } from "@zhizhang/core/text";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { listChapters, parseChapterForIndex, readChapter } from "../commands/chapter.js";
import { listLibrarySources, readLibraryCards } from "../commands/library.js";
import { assembleChapterContext } from "../context/prepare.js";
import { describePreparedContext } from "../context/preview.js";
import {
  BUILTIN_TECHNIQUE_SOURCE_ID,
  isBuiltinLibrarySource,
  searchBuiltinTechniques,
  splitSearchTerms,
} from "../domain/builtin-techniques.js";

const ALL_ROLES: readonly Role[] = [
  "lead",
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
];

const WorkSearchArgs = obj({
  scope: desc(
    lit("chapters", "techniques"),
    "检索范围：chapters(FTS5全书正文)/techniques(70内置+本地技法库)",
  ),
  query: desc(str({ min: 1, max: 200 }), "检索关键词或写作症状描述"),
  category: desc(opt(str({ min: 1 })), "可选技法分类筛选（scope=techniques）"),
  limit: desc(opt(int({ min: 1, max: 30 })), "最多返回条数"),
});

const CONTEXT_RESULT_CHARS = 24000;
const ContextBuildArgs = obj({
  chapterId: desc(str({ min: 1 }), "目标章节 ID，例如 ch-003"),
  purpose: desc(
    opt(lit("draft", "review", "revise", "plan")),
    "装包意图：draft(默认，0–6 层 11 块写手清场装包)/review/revise/plan",
  ),
  note: desc(opt(str({ max: 2000 })), "本章限定要求，可附一条场景技法或临时变调，仅本次有效"),
  budgetTokens: desc(
    opt(int({ min: 800, max: 200_000 })),
    "可选上下文 token 预算（触发本幕连续正文 l1-continuity 从幕首渐进降级）",
  ),
  maxActHan: desc(opt(int({ min: 500, max: 200_000 })), "可选本幕连续正文最大汉字数上限"),
  noProse: desc(opt(bool), "是否输出纯结构包（不内联正文，改为正文清单）"),
  continueFromExisting: desc(opt(bool), "是否半章断点续写"),
  previousChapterId: desc(
    opt(str({ min: 1, max: 64 })),
    "多章试读的上章 ID，可指向尚无正式稿的候选目录",
  ),
  previousCandidateId: desc(opt(str({ min: 1 })), "可选上一章候选 ID"),
  renderText: desc(opt(bool), "是否同时返回渲染后的前缀/后缀上下文文本（供 drafter 共享前缀使用）"),
});

function makeSnippet(body: string, needle: string): string {
  const idx = body.indexOf(needle);
  if (idx < 0) return clipText(body.replace(/\s+/g, " ").trim(), 140).text;
  const start = Math.max(0, idx - 50);
  const end = Math.min(body.length, idx + needle.length + 90);
  return `${start > 0 ? "…" : ""}${body.slice(start, end).replace(/\s+/g, " ")}${end < body.length ? "…" : ""}`;
}

export function fanqieSearchTools(work: string): ToolDefinition[] {
  const workSearchTool = defineTool({
    name: "work_search",
    description:
      "在全书正文执行 SQLite CJK FTS5 检索(chapters)，或按症状检索 70 张内置与本地技法库(techniques)。",
    params: WorkSearchArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 16_000,
    async run(args: Infer<typeof WorkSearchArgs>, ctx: ToolCtx) {
      const limit = args.limit ?? 8;
      if (args.scope === "techniques") {
        const builtin = searchBuiltinTechniques(args.query, {
          category: args.category,
          limit,
        });
        const cards = builtin.cards.map((c) => ({
          sourceId: BUILTIN_TECHNIQUE_SOURCE_ID,
          builtin: true,
          ...c,
        }));
        const libraryRoot =
          ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : "");
        if (libraryRoot) {
          const terms = splitSearchTerms(args.query);
          const sources = await listLibrarySources(libraryRoot).catch(() => []);
          for (const src of sources) {
            if (src.builtin || isBuiltinLibrarySource(src.id)) continue;
            const local = await readLibraryCards(libraryRoot, src.id).catch(() => ({ cards: [] }));
            for (const c of local.cards) {
              if (args.category && c.category !== args.category) continue;
              const hay = `${c.id} ${c.title} ${c.category} ${c.pattern} ${c.usage}`.toLowerCase();
              if (terms.length === 0 || terms.some((t) => hay.includes(t))) {
                cards.unshift({ sourceId: src.id, builtin: false, ...c });
              }
            }
          }
        }
        return {
          query: args.query,
          symptomMatches: builtin.symptomMatches,
          cards: cards.slice(0, limit),
        };
      }

      const terms = args.query
        .trim()
        .split(/[\s,，、；;]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      const queryTerms = terms.length > 0 ? terms : [args.query.trim()];
      const readonlyOpts = ctx.readonly ? { readonly: true } : undefined;
      const rows = await listChapters(work, readonlyOpts);
      const rowMap = new Map(rows.map((r) => [r.id, r]));
      const ftsIds = await searchChapterIndex(work, queryTerms, limit, parseChapterForIndex, {
        ...readonlyOpts,
        indexAlreadySynced: true,
      }).catch(() => null);
      const candidates = ftsIds
        ? ftsIds
            .map((id) => rowMap.get(id))
            .filter((r): r is NonNullable<typeof r> => r !== undefined)
        : rows;
      const hits: Array<{ chapterId: string; position: number; title: string; snippet: string }> =
        [];
      for (const row of candidates) {
        if (hits.length >= limit) break;
        const doc = await readChapter(work, row.id).catch(() => undefined);
        if (!doc) continue;
        const hitTerm = queryTerms.find((t) => doc.body.includes(t) || doc.meta.title.includes(t));
        if (!hitTerm && ftsIds === null) continue;
        hits.push({
          chapterId: row.id,
          position: row.position,
          title: doc.meta.title || row.title,
          snippet: makeSnippet(doc.body, hitTerm ?? queryTerms[0] ?? ""),
        });
      }
      return { query: args.query, hits };
    },
  });

  const contextBuildTool = defineTool({
    name: "context_build",
    description:
      "零模型调用装配指定章节的 写前包（首章读 opening.md，续写核对上章采用版本与 warnings.continuity；pace 只作统计口径），可渲染文本用于起稿或传给 drafter 共享前缀。",
    params: ContextBuildArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: CONTEXT_RESULT_CHARS,
    async run(args: Infer<typeof ContextBuildArgs>, ctx: ToolCtx) {
      const libraryRoot =
        ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : undefined);
      const req = {
        chapterId: args.chapterId,
        purpose: args.purpose ?? ("draft" as const),
        ...(args.note ? { note: args.note } : {}),
        ...(args.budgetTokens !== undefined ? { budgetTokens: args.budgetTokens } : {}),
        ...(args.maxActHan !== undefined ? { maxActHan: args.maxActHan } : {}),
        ...(args.noProse ? { noProse: true } : {}),
        ...(args.continueFromExisting ? { continueFromExisting: true } : {}),
        ...(args.previousChapterId ? { previousChapterId: args.previousChapterId } : {}),
        ...(args.previousCandidateId ? { previousCandidateId: args.previousCandidateId } : {}),
      };
      const prepared = await assembleChapterContext(work, req, {
        lock: ctx.lock,
        libraryRoot,
        readonly: ctx.readonly,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      });
      const blockers = prepared.diagnostics.blockers ?? [];
      const source = {
        derivedFrom: prepared.derivedFrom,
        budgetTokens: prepared.diagnostics.budget,
        overBy: prepared.diagnostics.overBy,
        canStage: prepared.diagnostics.canStage,
        blockers,
        promiseSource: prepared.diagnostics.promiseSource,
      };
      const rendered = renderContextPacket(prepared.packet);
      const output = !args.renderText
        ? {
            ...source,
            ...(prepared.derivedFrom ? { previousSource: prepared.derivedFrom } : {}),
            ...describePreparedContext(req, prepared),
          }
        : {
            chapterId: args.chapterId,
            ...source,
            position: prepared.position,
            route: prepared.position === 1 && !prepared.existingPrefix ? "opening" : "continuation",
            ...(prepared.derivedFrom ? { previousSource: prepared.derivedFrom } : {}),
            title: prepared.existingTitle ?? args.chapterId,
            targetWords: prepared.targetWords,
            pace: prepared.pace,
            estimate: prepared.packet.estimate,
            prefixText: rendered.system,
            suffixText: rendered.user,
            omitted: prepared.packet.omitted,
            ...(prepared.diagnostics.voiceBaseline !== undefined
              ? { voiceBaseline: prepared.diagnostics.voiceBaseline }
              : {}),
            ...(prepared.diagnostics.overdueForeshadowing
              ? { overdueForeshadowing: prepared.diagnostics.overdueForeshadowing }
              : {}),
            ...(prepared.diagnostics.warnings ? { warnings: prepared.diagnostics.warnings } : {}),
            degraded: prepared.diagnostics.degraded ?? false,
          };
      // The model sees a JSON tool envelope, not just the token-budgeted prose.
      // If the envelope would be clipped, do not hand out a usable context ID.
      if (JSON.stringify(output).length + 128 > CONTEXT_RESULT_CHARS) {
        const reason =
          "写前包超过工具返回上限，请减小 maxActHan，或用 noProse 配合 chapter_read 实读后再暂存。";
        recordContext(ctx, work, args.chapterId, prepared, reason);
        return {
          chapterId: args.chapterId,
          canStage: false,
          blockers: [...blockers, reason],
          degraded: true,
          estimate: prepared.packet.estimate,
          budgetTokens: source.budgetTokens,
          overBy: source.overBy,
        };
      }
      const contextId = recordContext(ctx, work, args.chapterId, prepared, blockers.join("；"));
      return { ...output, ...(contextId ? { contextId } : {}) };
    },
  });

  return [workSearchTool, contextBuildTool].map((t): ToolDefinition => t);
}
