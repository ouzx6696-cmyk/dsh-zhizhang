/**
 * 番茄长篇只读原子工具（3 个，readonly: true，支持并发批处理与无头 MCP 暴露）：
 * work_read / chapter_read / bible_query
 */
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { sha256, readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { clipText } from "@zhizhang/core/text";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { createBibleStore } from "../bible/store.js";
import { traceEntityTimeline } from "../bible/trace.js";
import { hotStateAsOf } from "../bible/view.js";
import { listCandidates, readCandidate } from "../commands/candidate.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import {
  listLibrarySources,
  readLibraryCards,
  readWorkReferenceBindings,
} from "../commands/library.js";
import { readWorkPlan } from "../commands/plan.js";
import { isBuiltinLibrarySource } from "../domain/builtin-techniques.js";
import { countChineseWords } from "../domain/chapter.js";
import { stratifiedSampleSource } from "../domain/dissect.js";
import { computeWorkLifecyclePulse } from "../domain/lifecycle.js";
import { VOICE_BASELINE_MIN_CHAPTERS, VOICE_BASELINE_WINDOW } from "../domain/rules.js";
import { computeVoiceBaseline } from "../domain/voice-baseline.js";
import { alignParagraphs, createLearningStore } from "../learning/index.js";
import { readWorkMeta } from "../storage/work.js";

const ALL_ROLES: readonly Role[] = [
  "lead",
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
];

const WorkReadArgs = obj({
  scope: desc(
    lit("overview", "plan", "learning", "library", "health"),
    "查询范围：overview(作品信息)/plan(卷幕章纲)/learning(个人风格学习)/library(技法卡与绑定)/health(最近体检)",
  ),
  volume: desc(opt(int({ min: 1 })), "可选限定卷序号（scope=plan）"),
  startChapter: desc(opt(int({ min: 1 })), "可选起始章序号（scope=plan）"),
  endChapter: desc(opt(int({ min: 1 })), "可选终止章序号（scope=plan）"),
  sourceId: desc(
    opt(str({ min: 1, max: 80 })),
    "可选拆书源 ID（scope=library，可配合 sample 分层抽样）",
  ),
  sample: desc(opt(bool), "scope=library 且指定 sourceId 时对样章执行开篇/中段/收尾分层抽样"),
  limit: desc(opt(int({ min: 1, max: 100 })), "最多返回条数"),
});

const ChapterReadArgs = obj({
  scope: desc(
    lit("list", "chapter", "candidates", "candidate", "diff"),
    "操作类型：list(目录)/chapter(正文)/candidates(候选列表)/candidate(候选正文)/diff(正式稿vs候选段落差异)",
  ),
  chapterId: desc(opt(str({ min: 1 })), "章节 ID，例如 ch-003"),
  candidateId: desc(opt(str({ min: 1 })), "候选 ID（candidate/diff 必填）"),
  offset: desc(opt(int({ min: 0 })), "续读时传上页 nextOffset"),
  expectedRevision: desc(opt(str()), "续读时传上页 revision"),
  maxChars: desc(opt(int({ min: 200, max: 40000 })), "每页最多 8000 字符，按 nextOffset 续读"),
});

const BibleQueryArgs = obj({
  scope: desc(
    lit("as_of", "audit", "pending", "trace"),
    "查询类型：as_of(第N章历史视图)/audit(规则巡检)/pending(待决队列)/trace(实体全书时间线)",
  ),
  position: desc(opt(int({ min: 1 })), "章序号（as_of/audit 使用，默认 9999）"),
  query: desc(opt(str({ min: 1, max: 200 })), "人物/物件/地点关键词（scope=trace 必填）"),
  includeBody: desc(opt(bool), "时间线是否附带正文命中摘录（scope=trace）"),
  limit: desc(opt(int({ min: 1, max: 50 })), "最多返回条数"),
});

export function fanqieReadTools(work: string): ToolDefinition[] {
  let fallbackLock: ReturnType<typeof createLockService> | undefined;
  const lockFor = (ctx: ToolCtx) =>
    ctx.lock ?? (fallbackLock ??= createLockService(ctx.clock ?? systemClock));
  const bibleFor = (ctx: ToolCtx) => createBibleStore(lockFor(ctx), ctx.clock ?? systemClock);

  const workReadTool = defineTool({
    name: "work_read",
    description: "读取番茄作品概览、三级卷幕章纲、个人风格学习规则、技法卡绑定或最近体检报告。",
    params: WorkReadArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 18_000,
    async run(args: Infer<typeof WorkReadArgs>, ctx: ToolCtx) {
      if (args.scope === "overview") {
        const [meta, plan, bible, chapters, healthEntries] = await Promise.all([
          readWorkMeta(work),
          readWorkPlan(work).catch(() => ({
            volumes: [],
            outlines: [],
            card: undefined,
            foundation: undefined,
          })),
          bibleFor(ctx)
            .read(work)
            .catch(() => undefined),
          listChapters(work, ctx.readonly ? { readonly: true } : undefined).catch(() => []),
          fs.readdir(path.join(work, "plan", "health")).catch(() => []),
        ]);
        const lastHealthUpTo = healthEntries
          .map((n) => Number(/^up-to-(\d+)\.json$/.exec(n)?.[1] ?? 0))
          .reduce((m, v) => Math.max(m, v), 0);
        const lifecyclePulse = computeWorkLifecyclePulse({
          chapters,
          publishedThrough: meta.publishedThrough,
          dailyTargetChars: meta.dailyTargetChars,
          voiceSamplesCount: bible?.style.voiceSamples.length ?? 0,
          hotState: bible?.hotState,
          threads: bible?.threads,
          volumesCount: plan.volumes.length,
          lastHealthUpTo,
        });
        const nonZeroRows = [...chapters]
          .filter((c) => c.position > 0)
          .sort((a, b) => a.position - b.position);
        let voiceBaseline = null;
        if (nonZeroRows.length >= VOICE_BASELINE_MIN_CHAPTERS) {
          const recent = nonZeroRows.slice(-VOICE_BASELINE_WINDOW);
          const bodies = await Promise.all(
            recent.map((r) =>
              readChapter(work, r.id)
                .then((d) => d.body)
                .catch(() => ""),
            ),
          );
          voiceBaseline = computeVoiceBaseline(bodies);
        }
        return {
          title: meta.title,
          grade: meta.grade,
          scale: meta.scale ?? null,
          writing: meta.writing,
          stylePack: meta.profile,
          publishedThrough: meta.publishedThrough ?? null,
          dailyTargetChars: meta.dailyTargetChars ?? null,
          targetTotalWords: meta.targetTotalWords ?? null,
          settings: meta.settings,
          chaptersCount: chapters.length,
          volumesCount: plan.volumes.length,
          outlinesCount: plan.outlines.length,
          pendingBible: bible?.pending.length ?? 0,
          rollupsCount: bible?.rollups?.length ?? 0,
          voiceSamplesCount: bible?.style.voiceSamples.length ?? 0,
          overdueForeshadowingCount: lifecyclePulse.overdueForeshadowing.length,
          voiceBaseline,
          hotStateHealth: lifecyclePulse.hotStateHealth,
          lifecyclePulse,
          card: plan.card ?? null,
          foundation: plan.foundation ?? null,
        };
      }
      if (args.scope === "plan") {
        const plan = await readWorkPlan(work);
        const volumes =
          args.volume !== undefined
            ? plan.volumes.filter((v) => v.volume === args.volume)
            : plan.volumes;
        const start = args.startChapter ?? 1;
        const end = args.endChapter ?? Number.MAX_SAFE_INTEGER;
        const outlines = plan.outlines
          .filter((o) => o.position >= start && o.position <= end)
          .slice(0, args.limit ?? 30);
        return { volumes, outlines, totalOutlines: plan.outlines.length };
      }
      if (args.scope === "learning") {
        const lock = lockFor(ctx);
        const [state, bible] = await Promise.all([
          createLearningStore(lock).read(work),
          bibleFor(ctx).read(work),
        ]);
        return {
          rules: bible.style.rules,
          patterns: state.patterns.slice(0, args.limit ?? 20),
        };
      }
      if (args.scope === "library") {
        const bindings = await readWorkReferenceBindings(work);
        const libraryRoot =
          ctx.libraryRoot ?? (ctx.workspaceRoot ? path.join(ctx.workspaceRoot, "拆书库") : "");
        if (args.sourceId && args.sample) {
          if (!libraryRoot) {
            throw new AppError("input.invalid", "未配置拆书库目录，无法抽样样章");
          }
          const srcPath = await resolveResourcePathAsync(
            libraryRoot,
            "sources",
            `${args.sourceId}.txt`,
          );
          const rawSource = await readTextIfExists(srcPath);
          if (rawSource === undefined) {
            throw new AppError("input.not_found", `未找到拆书源文本：${args.sourceId}`, {
              sourceId: args.sourceId,
            });
          }
          const sampled = stratifiedSampleSource(rawSource);
          const existingCards = await readLibraryCards(libraryRoot, args.sourceId).catch(() => ({
            cards: [],
          }));
          return {
            sourceId: args.sourceId,
            existingCardsCount: existingCards.cards.length,
            sampled,
          };
        }
        const sources = await listLibrarySources(libraryRoot).catch(() => []);
        const cardsBySource = new Map<
          string,
          Awaited<ReturnType<typeof readLibraryCards>>["cards"]
        >();
        const boundCards = [];
        for (const b of bindings) {
          if (!libraryRoot && !isBuiltinLibrarySource(b.sourceId)) continue;
          let cards = cardsBySource.get(b.sourceId);
          if (!cards) {
            const loaded = await readLibraryCards(libraryRoot, b.sourceId).catch(() => ({
              cards: [],
            }));
            cards = loaded.cards;
            cardsBySource.set(b.sourceId, cards);
          }
          for (const c of cards) {
            if (b.cardIds.includes(c.id)) boundCards.push({ ...c, scope: b.scope ?? "work" });
          }
        }
        return { bindings, boundCards, sources };
      }
      const healthDir = path.join(work, "plan", "health");
      const entries = await fs.readdir(healthDir).catch(() => []);
      const latest = entries
        .map((name) => ({ name, upTo: /^up-to-(\d+)\.json$/.exec(name)?.[1] }))
        .filter((x): x is { name: string; upTo: string } => x.upTo !== undefined)
        .sort((a, b) => Number(b.upTo) - Number(a.upTo))[0];
      if (!latest) return { latestFile: null, report: null };
      const raw = await readTextIfExists(path.join(healthDir, latest.name));
      let report: unknown = null;
      if (raw) {
        try {
          report = JSON.parse(raw);
        } catch {
          throw new AppError("storage.format_unsupported", `体检报告 JSON 损坏：${latest.name}`, {
            file: latest.name,
          });
        }
      }
      return {
        latestFile: latest.name,
        upToChapter: Number(latest.upTo),
        report,
      };
    },
  });

  const chapterReadTool = defineTool({
    name: "chapter_read",
    description: "读取番茄章节目录、正文、候选稿列表/正文，或对比正式稿与候选稿段落差异。",
    params: ChapterReadArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 20_000,
    async run(args: Infer<typeof ChapterReadArgs>, ctx: ToolCtx) {
      if (args.scope === "list") {
        return {
          chapters: await listChapters(work, ctx.readonly ? { readonly: true } : undefined),
        };
      }
      if (args.scope === "candidates") {
        return { candidates: await listCandidates(work, args.chapterId) };
      }
      const chapterId = args.chapterId?.trim();
      if (!chapterId) {
        throw new AppError("input.invalid", `scope=${args.scope} 需要提供 chapterId`, {
          field: "chapterId",
        });
      }
      const page = (raw: string, revision: string) => {
        const offset = args.offset ?? 0;
        if (args.expectedRevision !== undefined && args.expectedRevision !== revision)
          throw new AppError("storage.conflict", "正文已变化，请从头读取");
        if (offset > raw.length || (offset > 0 && !args.expectedRevision))
          throw new AppError("input.invalid", "续读需要有效位置和上一页版本");
        const part = clipText(raw.slice(offset), Math.min(args.maxChars ?? 8000, 8000));
        return {
          body: part.text,
          revision,
          offset,
          totalChars: raw.length,
          truncated: part.truncated,
          nextOffset: part.truncated ? offset + part.text.length : null,
        };
      };
      if (args.scope === "chapter") {
        const doc = await readChapter(work, chapterId);
        const body = page(doc.body, doc.meta.revision);
        return {
          id: doc.meta.id,
          title: doc.meta.title,
          status: doc.meta.status,
          wordCount: countChineseWords(doc.body),
          outline: doc.meta.outline ?? null,
          review: doc.meta.review ?? null,
          ...body,
        };
      }
      const candidateId = args.candidateId?.trim();
      if (!candidateId) {
        throw new AppError("input.invalid", `scope=${args.scope} 需要提供 candidateId`, {
          field: "candidateId",
        });
      }
      if (args.scope === "candidate") {
        const cand = await readCandidate(work, chapterId, candidateId);
        return { ...cand, ...page(cand.body, sha256(cand.body)) };
      }
      const [official, cand] = await Promise.all([
        readChapter(work, chapterId).catch(() => null),
        readCandidate(work, chapterId, candidateId),
      ]);
      const hunks = alignParagraphs(official?.body ?? "", cand.body);
      return {
        chapterId,
        candidateId,
        officialWords: official ? countChineseWords(official.body) : 0,
        candidateWords: cand.wordCount,
        totalChanges: hunks.length,
        samples: hunks.slice(0, 10).map((h) => ({
          kind: h.kind,
          before: h.before.slice(0, 140),
          after: h.after.slice(0, 140),
        })),
      };
    },
  });

  const bibleQueryTool = defineTool({
    name: "bible_query",
    description:
      "查询设定集历史时间片(as_of)、规则审计(audit)、待决队列(pending)或跨全书实体时间线(trace)。",
    params: BibleQueryArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 18_000,
    async run(args: Infer<typeof BibleQueryArgs>, ctx: ToolCtx) {
      const bible = bibleFor(ctx);
      if (args.scope === "trace") {
        const query = args.query?.trim();
        if (!query)
          throw new AppError("input.invalid", "scope=trace 需要提供 query", { field: "query" });
        return traceEntityTimeline(
          work,
          query,
          { includeBody: args.includeBody, maxBodyHits: args.limit ?? 20 },
          lockFor(ctx),
        );
      }
      const all = await bible.read(work);
      if (args.scope === "pending") {
        return {
          count: all.pending.length,
          items: all.pending.slice(0, args.limit ?? 25),
        };
      }
      const pos = args.position ?? Math.max(1, all.chapters.length + 1);
      if (args.scope === "audit") {
        return { upTo: pos, findings: bible.audit(all, pos) };
      }
      const view = bible.asOf(all, pos);
      return {
        position: view.position,
        entities: view.entities.map((e) => ({
          id: e.id,
          kind: e.kind,
          name: e.name,
          aliases: e.aliases,
          summary: e.summary,
          voiceAnchor: e.voiceAnchor ?? null,
          locked: e.locked,
          global: Boolean(e.global),
        })),
        states: view.states,
        threads: view.threads,
        knowledge: view.knowledge,
        rollups: view.rollups ?? [],
        hotState: hotStateAsOf(all, pos) ?? null,
        voiceSamplesCount: all.style.voiceSamples.length,
        pendingCount: all.pending.length,
      };
    },
  });

  return [workReadTool, chapterReadTool, bibleQueryTool].map((t): ToolDefinition => t);
}
