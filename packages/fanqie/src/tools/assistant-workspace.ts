/**
 * 番茄写作助手工作区规划读取、FTS5 全书搜索与非破坏性协作工具：
 * 严守“作者是裁判、助手零直写”红线，只读取或向宿主投递结构化任务单/行内建议。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { readTextIfExists } from "@zhizhang/core/fs";
import { searchChapterIndex } from "@zhizhang/core/index-db";
import { createLockService } from "@zhizhang/core/lock";
import { desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { clipText, hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import { defineTool, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { createBibleStore } from "../bible/store.js";
import { listChapters, parseChapterForIndex, readChapter } from "../commands/chapter.js";
import { readWorkPlan } from "../commands/plan.js";

const ReadPlanningArgs = obj({
  scope: desc(
    lit("outline", "health", "pending", "runs", "search"),
    "查询范围：outline(三级纲要)/health(最近体检)/pending(设定待决)/runs(流水线运行)/search(全书检索)",
  ),
  volume: desc(opt(int({ min: 1 })), "仅返回指定卷（scope=outline）"),
  startChapter: desc(opt(int({ min: 1 })), "起始章序号（scope=outline）"),
  endChapter: desc(opt(int({ min: 1 })), "结束章序号（scope=outline）"),
  query: desc(opt(str({ min: 1, max: 200 })), "全文检索关键词（scope=search 必填）"),
  runId: desc(opt(str({ min: 1, max: 120 })), "指定运行 ID（scope=runs）"),
  limit: desc(opt(int({ min: 1, max: 50 })), "最多返回条数"),
});

const PrefillBriefArgs = obj({
  chapterId: desc(opt(str({ min: 1 })), "目标章节 id，例如 ch-003"),
  goal: desc(opt(str({ max: 1000 })), "本章写作目标"),
  beats: desc(opt(str({ max: 3000 })), "多行节拍列表"),
  keep: desc(opt(str({ max: 1000 })), "必须保留的关键原句"),
  avoid: desc(opt(str({ max: 1000 })), "本轮重点规避的问题"),
});

const SuggestPatchArgs = obj({
  chapterId: desc(str({ min: 1 }), "目标章节 id"),
  quote: desc(str({ min: 1, max: 4000 }), "正文中逐字存在的精确原句片段"),
  replacement: desc(str({ max: 6000 }), "建议替换后的文本（仅作界面建议，不改磁盘）"),
  rationale: desc(str({ min: 1, max: 500 }), "修改原因与预期效果"),
});

async function readLatestHealthReport(work: string) {
  const healthDir = path.join(work, "plan", "health");
  const entries = await fs.readdir(healthDir).catch(() => []);
  const reports = entries
    .map((name) => ({ name, upTo: /^up-to-(\d+)\.json$/.exec(name)?.[1] }))
    .filter((item): item is { name: string; upTo: string } => item.upTo !== undefined)
    .sort((a, b) => Number(b.upTo) - Number(a.upTo));
  const latest = reports[0];
  if (!latest) return { latestFile: null, findings: [] };
  const raw = await readTextIfExists(path.join(healthDir, latest.name));
  if (!raw) return { latestFile: null, findings: [] };
  const parsed: unknown = JSON.parse(raw);
  return {
    latestFile: latest.name,
    upToChapter: Number(latest.upTo),
    report: typeof parsed === "object" && parsed !== null ? parsed : null,
  };
}

function makeSnippet(body: string, needle: string): string {
  const idx = body.indexOf(needle);
  if (idx < 0) return clipText(body.replace(/\s+/g, " ").trim(), 140).text;
  const start = Math.max(0, idx - 40);
  const end = Math.min(body.length, idx + needle.length + 80);
  const slice = body.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${slice}${end < body.length ? "…" : ""}`;
}

async function searchWorkChapters(work: string, query: string, limit: number) {
  const terms = query
    .trim()
    .split(/[\s,，、；;]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const queryTerms = terms.length > 0 ? terms : [query.trim()];
  const rows = await listChapters(work);
  const rowMap = new Map(rows.map((r) => [r.id, r]));

  const ftsIds = await searchChapterIndex(work, queryTerms, limit, parseChapterForIndex).catch(
    () => null,
  );
  const candidateRows = ftsIds
    ? ftsIds.map((id) => rowMap.get(id)).filter((r): r is NonNullable<typeof r> => r !== undefined)
    : rows;

  const hits: Array<{ chapterId: string; position: number; title: string; snippet: string }> = [];
  for (const row of candidateRows) {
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
  return { query, hits };
}

export function fanqieWorkspaceTools(work: string): ToolDefinition[] {
  const readPlanningTool = defineTool({
    name: "fanqie_read_planning",
    description:
      "只读查询全书卷/幕/章纲(outline)、最近全书体检(health)、设定待决项(pending)、流水线运行状态(runs)及全书 FTS5 正文检索(search)。",
    params: ReadPlanningArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof ReadPlanningArgs>, ctx: ToolCtx) {
      const limit = args.limit ?? 15;
      if (args.scope === "outline") {
        const plan = await readWorkPlan(work);
        const volumes =
          args.volume !== undefined
            ? plan.volumes.filter((v) => v.volume === args.volume)
            : plan.volumes;
        const start = args.startChapter ?? 1;
        const end = args.endChapter ?? Number.MAX_SAFE_INTEGER;
        const outlines = plan.outlines
          .filter((o) => o.position >= start && o.position <= end)
          .slice(0, limit);
        return { scope: "outline", volumes, outlines, totalOutlines: plan.outlines.length };
      }
      if (args.scope === "health") {
        return { scope: "health", ...(await readLatestHealthReport(work)) };
      }
      if (args.scope === "pending") {
        const clock = ctx.clock ?? systemClock;
        const lock = ctx.lock ?? createLockService(clock);
        const bible = await createBibleStore(lock, clock).read(work);
        return {
          scope: "pending",
          count: bible.pending.length,
          items: bible.pending.slice(0, limit).map((p) => ({
            id: p.id,
            type: p.op.type,
            located: p.located,
            conflictsWith: p.conflictsWith ?? null,
            settlement: p.settlement ?? null,
          })),
        };
      }
      if (args.scope === "runs") {
        const runs = ctx.host?.inspectRuns ? await ctx.host.inspectRuns(limit, args.runId) : [];
        return { scope: "runs", runs };
      }
      const query = args.query?.trim();
      if (!query) {
        throw new AppError("input.invalid", "全文检索(scope=search)需要提供 query 关键词", {
          field: "query",
        });
      }
      return { scope: "search", ...(await searchWorkChapters(work, query, limit)) };
    },
  });

  const prefillBriefTool = defineTool({
    name: "fanqie_prefill_brief",
    description:
      "把与作者商定的章节目标、节拍、保留原句与规避项预填到右侧流水线任务单，不直接生成或修改正文。",
    params: PrefillBriefArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof PrefillBriefArgs>, ctx: ToolCtx) {
      if (!ctx.host?.prefillBrief) {
        throw new AppError("gate.denied", "当前会话不支持预填写作任务单");
      }
      ctx.host.prefillBrief(args);
      return { prefilled: true, chapterId: args.chapterId ?? null };
    },
  });

  const suggestPatchTool = defineTool({
    name: "fanqie_suggest_patch",
    description:
      "针对正文中逐字定位的一处片段提出局部改写建议并推送给作者界面确认，绝不直接写入章节文件。",
    params: SuggestPatchArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof SuggestPatchArgs>, ctx: ToolCtx) {
      if (!ctx.host?.suggestPatch) {
        throw new AppError("gate.denied", "当前会话不支持推送局部改写建议");
      }
      const doc = await readChapter(work, args.chapterId);
      const normBody = normalizeQuoteWhitespace(doc.body);
      const located = doc.body.includes(args.quote) || hasNormalizedQuote(normBody, args.quote);
      if (!located) {
        throw new AppError(
          "input.not_found",
          "无法在章节正文中定位所引原句，请先读取原文并逐字引用",
          { chapterId: args.chapterId },
        );
      }
      ctx.host.suggestPatch(args);
      return { suggested: true, chapterId: args.chapterId };
    },
  });

  return [readPlanningTool, prefillBriefTool, suggestPatchTool];
}
