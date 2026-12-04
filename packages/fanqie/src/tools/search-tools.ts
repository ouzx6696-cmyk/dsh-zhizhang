/**
 * 番茄长篇检索与上下文构建只读原子工具（2 个，readonly: true）：
 * work_search / context_build
 */
import path from "node:path";
import { renderContextPacket } from "@zhizhang/core/agent";
import { searchChapterIndex } from "@zhizhang/core/index-db";
import { bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { clipText } from "@zhizhang/core/text";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { listChapters, parseChapterForIndex, readChapter } from "../commands/chapter.js";
import { listLibrarySources, readLibraryCards } from "../commands/library.js";
import { assembleChapterContext, previewChapterContext } from "../context/prepare.js";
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

const ContextBuildArgs = obj({
  chapterId: desc(str({ min: 1 }), "目标章节 ID，例如 ch-003"),
  note: desc(opt(str({ max: 2000 })), "可选写作要求"),
  continueFromExisting: desc(opt(bool), "是否半章断点续写"),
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
      const ftsIds = await searchChapterIndex(
        work,
        queryTerms,
        limit,
        parseChapterForIndex,
        readonlyOpts,
      ).catch(() => null);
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
      "零模型调用装配指定章节的 L0–L6 分层上下文包（含前文交接、L5 检索、在场实体声线与到期伏笔），可渲染文本用于起稿或传给 drafter 共享前缀。",
    params: ContextBuildArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 24_000,
    async run(args: Infer<typeof ContextBuildArgs>, ctx: ToolCtx) {
      const libraryRoot =
        ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : undefined);
      if (!args.renderText) {
        return previewChapterContext(
          work,
          {
            chapterId: args.chapterId,
            ...(args.note ? { note: args.note } : {}),
            ...(args.continueFromExisting ? { continueFromExisting: true } : {}),
            ...(args.previousCandidateId ? { previousCandidateId: args.previousCandidateId } : {}),
          },
          { lock: ctx.lock, libraryRoot, readonly: ctx.readonly },
        );
      }
      const prepared = await assembleChapterContext(
        work,
        {
          chapterId: args.chapterId,
          ...(args.note ? { note: args.note } : {}),
          ...(args.continueFromExisting ? { continueFromExisting: true } : {}),
          ...(args.previousCandidateId ? { previousCandidateId: args.previousCandidateId } : {}),
        },
        { lock: ctx.lock, libraryRoot, readonly: ctx.readonly },
      );
      const rendered = renderContextPacket(prepared.packet);
      return {
        chapterId: args.chapterId,
        position: prepared.position,
        title: prepared.existingTitle ?? args.chapterId,
        targetWords: prepared.targetWords,
        pace: prepared.pace,
        estimate: prepared.packet.estimate,
        prefixText: rendered.system,
        suffixText: rendered.user,
        omitted: prepared.packet.omitted,
      };
    },
  });

  return [workSearchTool, contextBuildTool].map((t): ToolDefinition => t);
}
