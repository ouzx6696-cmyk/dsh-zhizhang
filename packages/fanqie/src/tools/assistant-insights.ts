/**
 * 番茄写作助手扩展只读洞察工具：参考卡绑定、改稿学习偏好、候选稿段落差异摘要。
 * 全为 readonly: true，严守“作者是裁判、助手零直写”红线。
 */
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { bool, desc, int, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { createBibleStore } from "../bible/store.js";
import { traceEntityTimeline } from "../bible/trace.js";
import { readCandidate } from "../commands/candidate.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import {
  listLibrarySources,
  readLibraryCards,
  readWorkReferenceBindings,
} from "../commands/library.js";
import {
  BUILTIN_TECHNIQUE_SOURCE_ID,
  isBuiltinLibrarySource,
  searchBuiltinTechniques,
  splitSearchTerms,
} from "../domain/builtin-techniques.js";
import { countChineseWords } from "../domain/chapter.js";
import { inspectChapterText } from "../domain/inspect.js";
import { alignParagraphs, createLearningStore } from "../learning/index.js";
import { resolveWorkPace } from "../pipelines/chapter/review-context.js";

const NoArgs = obj({});
const DiffCandidateArgs = obj({
  chapterId: desc(str({ min: 1 }), "章节 id"),
  candidateId: desc(str({ min: 1 }), "候选 id"),
});
const TraceEntityArgs = obj({
  query: desc(str({ min: 1 }), "人物、物件、地点、势力或关键词"),
  includeBody: desc(opt(bool), "是否回查已写章节正文片段，缺省 false"),
  maxBodyHits: desc(opt(int({ min: 1, max: 100 })), "正文回查最大命中条数，缺省 30"),
});
const RecommendTechniquesArgs = obj({
  symptom: desc(
    str({ min: 1 }),
    "当前写作卡点或症状，例如：开头不抓人、中段重复、视角越界、感叹号失控",
  ),
  category: desc(opt(str({ min: 1 })), "可选技法分类筛选"),
  limit: desc(opt(int({ min: 1, max: 15 })), "最多返回技法条数，缺省 6"),
});
const InspectChaptersArgs = obj({
  chapterId: desc(opt(str({ min: 1 })), "仅质检指定章节 id，可省略"),
  startPosition: desc(opt(int({ min: 1 })), "起始章序号，缺省 1"),
  endPosition: desc(opt(int({ min: 1 })), "终止章序号，缺省按起始范围最多巡检 30 章"),
});

export function fanqieInsightTools(work: string): ToolDefinition[] {
  let fallbackLock: ReturnType<typeof createLockService> | undefined;
  const lockFor = (ctx: ToolCtx) =>
    ctx.lock ?? (fallbackLock ??= createLockService(ctx.clock ?? systemClock));

  const listLibraryCardsTool = defineTool({
    name: "fanqie_list_library_cards",
    description: "查看当前作品已绑定的拆书参考卡与写作文件夹拆书库可用素材。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run(_args, ctx: ToolCtx) {
      const bindings = await readWorkReferenceBindings(work);
      const libraryRoot =
        ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : "");
      const sources = await listLibrarySources(libraryRoot).catch(() => []);
      const boundCards = [];
      for (const b of bindings) {
        if (!libraryRoot && !isBuiltinLibrarySource(b.sourceId)) continue;
        const { cards } = await readLibraryCards(libraryRoot, b.sourceId).catch(() => ({
          cards: [],
        }));
        for (const c of cards) {
          if (b.cardIds.includes(c.id)) {
            boundCards.push({
              id: c.id,
              sourceId: b.sourceId,
              scope: b.scope ?? "work",
              chapterId: b.chapterId ?? null,
              title: c.title,
              category: c.category,
              layer: c.layer ?? null,
              dimension: c.dimension ?? null,
              pattern: c.pattern,
              steps: c.steps ?? [],
              transfer: c.transfer ?? null,
              mustNotCopy: c.mustNotCopy ?? [],
              failWhen: c.failWhen ?? null,
              quoteStatus: c.quoteStatus ?? null,
              usage: c.usage,
            });
          }
        }
      }
      return { bindings, boundCards, sources };
    },
  });

  const readLearningTool = defineTool({
    name: "fanqie_read_learning",
    description: "读取本书已生效的风格契约规则与从作者改稿中识别出的偏好模式。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run(_args, ctx: ToolCtx) {
      const lock = lockFor(ctx);
      const [state, bible] = await Promise.all([
        createLearningStore(lock).read(work),
        createBibleStore(lock, ctx.clock ?? systemClock).read(work),
      ]);
      return {
        rules: bible.style.rules,
        patterns: state.patterns.slice(0, 20).map((p) => ({
          signature: p.signature,
          kind: p.kind,
          condition: p.condition,
          change: p.change,
          count: p.count,
          promoted: p.promoted,
          status: p.status ?? (p.promoted ? "accepted" : "observing"),
        })),
      };
    },
  });

  const diffCandidateTool = defineTool({
    name: "fanqie_diff_candidate",
    description: "对比正式稿与候选稿的段落级改动摘要，返回新增、修改与删减条数及关键片段。",
    params: DiffCandidateArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof DiffCandidateArgs>) {
      const [official, cand] = await Promise.all([
        readChapter(work, args.chapterId).catch(() => null),
        readCandidate(work, args.chapterId, args.candidateId),
      ]);
      const hunks = alignParagraphs(official?.body ?? "", cand.body);
      return {
        chapterId: args.chapterId,
        candidateId: args.candidateId,
        officialWords: official ? countChineseWords(official.body) : 0,
        candidateWords: cand.wordCount,
        totalChanges: hunks.length,
        samples: hunks.slice(0, 8).map((h) => ({
          kind: h.kind,
          before: h.before.slice(0, 120),
          after: h.after.slice(0, 120),
        })),
      };
    },
  });

  const traceEntityTool = defineTool({
    name: "fanqie_trace_entity",
    description:
      "按人物、物件、地点或关键词跨全书串联时间线（实体、状态、知情、伏笔、章节记录与可选正文摘录）。",
    params: TraceEntityArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof TraceEntityArgs>, ctx: ToolCtx) {
      return traceEntityTimeline(
        work,
        args.query,
        {
          includeBody: args.includeBody,
          maxBodyHits: args.maxBodyHits,
        },
        lockFor(ctx),
      );
    },
  });

  const recommendTechniquesTool = defineTool({
    name: "fanqie_recommend_techniques",
    description:
      "按当前写作症状或卡点检索内置 9 类技法库与本地拆书卡，返回根因判断、实操步骤与失效边界。",
    params: RecommendTechniquesArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof RecommendTechniquesArgs>, ctx: ToolCtx) {
      const limit = args.limit ?? 6;
      const builtin = searchBuiltinTechniques(args.symptom, {
        category: args.category,
        limit,
      });
      const builtinResults = builtin.cards.map((c) => ({
        sourceId: BUILTIN_TECHNIQUE_SOURCE_ID,
        builtin: true,
        id: c.id,
        title: c.title,
        category: c.category,
        layer: c.layer ?? null,
        pattern: c.pattern,
        steps: c.steps ?? [],
        transfer: c.transfer ?? null,
        failWhen: c.failWhen ?? null,
        usage: c.usage,
      }));
      const localResults: typeof builtinResults = [];
      const libraryRoot =
        ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : "");
      if (libraryRoot) {
        const terms = splitSearchTerms(args.symptom);
        const sources = await listLibrarySources(libraryRoot).catch(() => []);
        for (const src of sources) {
          if (src.builtin || isBuiltinLibrarySource(src.id)) continue;
          const { cards } = await readLibraryCards(libraryRoot, src.id).catch(() => ({
            cards: [],
          }));
          for (const c of cards) {
            if (args.category && c.category !== args.category) continue;
            const hay =
              `${c.id} ${c.title} ${c.category} ${c.pattern} ${c.usage} ${c.transfer ?? ""} ${c.failWhen ?? ""} ${(c.steps ?? []).join(" ")}`.toLowerCase();
            if (terms.length === 0 || terms.some((t) => hay.includes(t))) {
              localResults.push({
                sourceId: src.id,
                builtin: false,
                id: c.id,
                title: c.title,
                category: c.category,
                layer: c.layer ?? null,
                pattern: c.pattern,
                steps: c.steps ?? [],
                transfer: c.transfer ?? null,
                failWhen: c.failWhen ?? null,
                usage: c.usage,
              });
            }
          }
        }
      }
      const localCap = Math.max(
        limit - builtinResults.length,
        Math.min(localResults.length, Math.ceil(limit / 2)),
      );
      const pickedLocal = localResults.slice(0, localCap);
      const pickedBuiltin = builtinResults.slice(0, Math.max(0, limit - pickedLocal.length));
      return {
        symptom: args.symptom,
        symptomMatches: builtin.symptomMatches,
        cards: [...pickedLocal, ...pickedBuiltin],
      };
    },
  });

  const inspectChaptersTool = defineTool({
    name: "fanqie_inspect_chapters",
    description:
      "零模型调用机械质检章节正文（汉字数、对话占比、感叹号密度、施工残留、残废标点与视角越界线索）。",
    params: InspectChaptersArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof InspectChaptersArgs>) {
      const [rows, pace] = await Promise.all([listChapters(work), resolveWorkPace(work)]);
      const startPos = args.startPosition ?? 1;
      const endPos = args.endPosition ?? startPos + 29;
      const picked = args.chapterId
        ? rows.filter((r) => r.id === args.chapterId)
        : rows.filter((r) => r.position >= startPos && r.position <= endPos).slice(0, 30);
      if (args.chapterId && picked.length === 0) {
        throw new AppError("input.not_found", `未找到章节：${args.chapterId}`, {
          chapterId: args.chapterId,
        });
      }

      const inspected = await Promise.all(
        picked.map(async (row) => {
          const doc = await readChapter(work, row.id);
          const report = inspectChapterText(doc.body, { pace });
          return {
            chapterId: row.id,
            position: row.position,
            title: row.title,
            status: row.status,
            passed: report.passed,
            metrics: report.metrics,
            hardIssues: report.hardIssues,
            softHints: report.softHints,
          };
        }),
      );
      const count = inspected.length;
      const avgHanCount =
        count > 0 ? Math.round(inspected.reduce((s, c) => s + c.metrics.hanCount, 0) / count) : 0;
      const avgDialogueRatio =
        count > 0
          ? Math.round((inspected.reduce((s, c) => s + c.metrics.dialogueRatio, 0) / count) * 10) /
            10
          : 0;
      return { pace, count, avgHanCount, avgDialogueRatio, chapters: inspected };
    },
  });

  return [
    listLibraryCardsTool,
    readLearningTool,
    diffCandidateTool,
    traceEntityTool,
    recommendTechniquesTool,
    inspectChaptersTool,
  ];
}
