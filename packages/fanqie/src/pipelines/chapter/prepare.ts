import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { readJson, readTextIfExists, resolveResourcePath, sha256 } from "@zhizhang/core/fs";
import { createLockService, type LockService } from "@zhizhang/core/lock";
import type { ContextPacket, RunCtx } from "@zhizhang/core/pipeline";
import { createBibleStore } from "../../bible/store.js";
import { readCandidate } from "../../commands/candidate.js";
import { listChapters, readChapter } from "../../commands/chapter.js";
import { readLibraryCards, readWorkReferenceBindings } from "../../commands/library.js";
import { readWorkPlan } from "../../commands/plan.js";
import {
  buildChapterContextWithDiagnostics,
  formatHandoffNatural,
  type BookPlanContext,
  type ContextDiagnostics,
} from "../../context/builder.js";
import { parseChapterMarkdown } from "../../domain/chapter.js";
import { resolveChapterPlan, type ResolvedChapterPlan } from "../../domain/plan.js";
import { WorkMetaSchema } from "../../storage/work.js";
import type { BookPace } from "../book/schemas.js";
import { resolveWorkPace } from "./review-context.js";
import { resolvePreviousTextMode } from "./rules.js";
import type { ChapterPipelineState, ChapterReq, DerivedFrom, DraftOutput } from "./schemas.js";

const DEFAULT_INPUT_BUDGET = 12000;
const CONTINUATION_ANCHOR_CHARS = 500;

export interface PreparedChapter {
  packet: ContextPacket;
  diagnostics: ContextDiagnostics;
  resolvedPlan: ResolvedChapterPlan;
  targetWords: number;
  position: number;
  outlineText: string;
  grade: "economy" | "standard" | "premium";
  pace: BookPace;
  appliedCardIds: string[];
  existingPrefix?: string;
  existingTitle?: string;
  derivedFrom?: DerivedFrom;
}

export interface ContextPreviewResult {
  chapterId: string;
  position: number;
  title: string;
  targetWords: number;
  grade: "economy" | "standard" | "premium";
  pace: BookPace;
  outlineSource: ResolvedChapterPlan["outlineSource"];
  volumeTitle?: string;
  actTitle?: string;
  actProgress?: string;
  nextChapterTitle?: string;
  diagnostics: ContextDiagnostics;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function verifyLockedPrefix(existingPrefix: string, body: string): boolean {
  const prefix = normalizeLineEndings(existingPrefix).trim();
  if (!prefix) return true;
  const candidate = normalizeLineEndings(body).trim();
  return candidate.startsWith(prefix);
}

export function stitchContinuation(
  existingPrefix: string,
  draft: DraftOutput,
  fallbackTitle: string,
): DraftOutput {
  const trimmedPrefix = normalizeLineEndings(existingPrefix).trim();
  const trimmedBody = normalizeLineEndings(draft.body).trim();
  const title = draft.title.trim() || fallbackTitle;
  if (!trimmedPrefix) return { title, body: trimmedBody };
  if (trimmedBody.startsWith(trimmedPrefix)) return { title, body: trimmedBody };
  const tailAnchor =
    trimmedPrefix.length > CONTINUATION_ANCHOR_CHARS
      ? trimmedPrefix.slice(-CONTINUATION_ANCHOR_CHARS).trim()
      : "";
  const rest =
    tailAnchor && trimmedBody.startsWith(tailAnchor)
      ? trimmedBody.slice(tailAnchor.length).trimStart()
      : trimmedBody;
  return {
    title,
    body: rest ? `${trimmedPrefix}\n\n${rest}` : trimmedPrefix,
  };
}

function buildBookPlanContext(
  workTitle: string | undefined,
  plan: Awaited<ReturnType<typeof readWorkPlan>>,
  resolved: ResolvedChapterPlan,
  pace: BookPace,
): BookPlanContext {
  const { volume: vol, act, nextChapter: next, actProgress } = resolved;
  const actSummary = act
    ? [act.goal, act.escalation ? `升级：${act.escalation}` : ""].filter(Boolean).join("；")
    : "";
  return {
    title: workTitle ?? plan.card?.title,
    genre: plan.card?.genre,
    pace,
    readerPromise: plan.card?.readerPromise,
    coreConflict: plan.foundation?.coreConflict,
    currentVolume: vol && {
      volume: vol.volume,
      title: vol.title,
      summary: vol.summary ?? "",
      ...(vol.entryCondition ? { entryCondition: vol.entryCondition } : {}),
      ...(vol.exitGoal ? { exitGoal: vol.exitGoal } : {}),
    },
    currentAct: act && {
      id: act.id,
      title: act.title,
      summary: actSummary,
      startChapter: act.startChapter,
      endChapter: act.endChapter,
      ...(act.climax ? { climax: act.climax } : {}),
      ...(actProgress ? { progressText: `第 ${actProgress.index}/${actProgress.total} 章` } : {}),
    },
    nextChapter: next && {
      chapter: next.position,
      title: next.title,
      goal: next.synopsis,
      conflict: next.conflict,
      hook: next.hook,
    },
  };
}

type ChapterPreviewReq = Omit<Partial<ChapterReq>, "brief"> & {
  chapterId: string;
  brief?: Partial<NonNullable<ChapterReq["brief"]>>;
};

async function assembleChapterContext(
  workPath: string,
  req: ChapterPreviewReq,
  bibleStore: ReturnType<typeof createBibleStore>,
  options: { inputBudget?: number; libraryRoot?: string },
): Promise<PreparedChapter> {
  const [workMeta, chapterRaw, bible, chapters, plan, allBindings, fallbackPace] =
    await Promise.all([
      readJson(path.join(workPath, "work.json"), WorkMetaSchema),
      readTextIfExists(resolveResourcePath(workPath, "chapters", `${req.chapterId}.md`)),
      bibleStore.read(workPath),
      listChapters(workPath),
      readWorkPlan(workPath),
      readWorkReferenceBindings(workPath),
      resolveWorkPace(workPath),
    ]);

  const parsedChapter = chapterRaw ? parseChapterMarkdown(chapterRaw) : undefined;
  const existingPrefix = req.continueFromExisting ? (parsedChapter?.body.trim() ?? "") : undefined;
  if (req.continueFromExisting && (!existingPrefix || existingPrefix.length === 0)) {
    throw new AppError("input.invalid", `当前章节尚无已写正文，无法断点续写：${req.chapterId}`, {
      chapterId: req.chapterId,
    });
  }

  const parsedPos = req.position ? Number.parseInt(req.position, 10) : NaN;
  const listedSelf = chapters.find((c) => c.id === req.chapterId);
  const position =
    Number.isFinite(parsedPos) && parsedPos > 0
      ? parsedPos
      : listedSelf && listedSelf.position > 0
        ? listedSelf.position
        : Number(/\d+/.exec(req.chapterId)?.[0]) || bible.chapters.length + 1;

  const resolvedPlan = resolveChapterPlan({
    position,
    volumes: plan.volumes,
    outlines: plan.outlines,
    chapterOverride: parsedChapter?.meta.outline,
    fallbackText: req.note ?? `章节 ${req.chapterId}`,
  });
  const outlineText = resolvedPlan.outlineText || (req.note ?? `章节 ${req.chapterId}`);
  const pace: BookPace = plan.card?.pace ?? fallbackPace;

  const view = bibleStore.asOf(bible, position);
  const prevRecord = bible.chapters
    .filter((c) => c.position < position)
    .sort((a, b) => b.position - a.position)[0];

  const previous = chapters.filter((chapter) => chapter.position < position).at(-1);
  let previousBody: string | undefined;
  let derivedFrom: DerivedFrom | undefined;
  let useFormalPrevSummary = true;
  if (previous) {
    if (req.previousCandidateId) {
      const prevCand = await readCandidate(workPath, previous.id, req.previousCandidateId);
      previousBody = prevCand.body;
      derivedFrom = {
        kind: "candidate",
        chapterId: previous.id,
        candidateId: req.previousCandidateId,
        sourceHash: sha256(prevCand.body),
      };
      useFormalPrevSummary = false;
    } else {
      const prevDoc = await readChapter(workPath, previous.id);
      previousBody = prevDoc.body;
      const prevKind: DerivedFrom["kind"] =
        prevDoc.meta.status === "final"
          ? "final"
          : prevDoc.meta.status === "reviewed"
            ? "reviewed"
            : "drafted";
      derivedFrom = {
        kind: prevKind,
        chapterId: previous.id,
        sourceHash: sha256(prevDoc.body),
      };
    }
  }

  const prevSummary = useFormalPrevSummary ? prevRecord?.summary : undefined;
  const prevHandoff =
    useFormalPrevSummary && prevRecord
      ? formatHandoffNatural(prevRecord.handoff, prevRecord.hook, prevRecord.emotion)
      : undefined;

  const scanCorpus = [
    outlineText,
    req.note ?? "",
    req.brief?.goal ?? "",
    ...(req.brief?.agreedBeats ?? []),
    ...resolvedPlan.involvedEntities,
    ...resolvedPlan.payoffThreads,
    prevSummary ?? "",
    previousBody?.slice(-800) ?? "",
    existingPrefix?.slice(-600) ?? "",
  ].filter(Boolean);
  const directHits = bibleStore.match(view, scanCorpus);
  const hits = bibleStore.expandRelated(view, directHits, 4);

  const activeBindings = allBindings
    .filter((b) => (b.scope ?? "work") === "work" || b.chapterId === req.chapterId)
    .sort((a, b) =>
      (a.scope ?? "work") === "chapter" ? -1 : (b.scope ?? "work") === "chapter" ? 1 : 0,
    );
  const loadedCards =
    options.libraryRoot && activeBindings.length > 0
      ? (
          await Promise.all(
            activeBindings.map(async (binding) => {
              const { cards } = await readLibraryCards(options.libraryRoot ?? "", binding.sourceId);
              const scope = binding.scope ?? "work";
              return cards
                .filter((card) => binding.cardIds.includes(card.id))
                .map((card) => ({ ...card, scope }));
            }),
          )
        ).flat()
      : [];
  const briefCardSet = req.brief?.boundCardIds ? new Set(req.brief.boundCardIds) : null;
  const seenCard = new Set<string>();
  const referenceCards = loadedCards
    .filter((card) => {
      if (seenCard.has(card.id)) return false;
      if (briefCardSet && briefCardSet.size > 0 && !briefCardSet.has(card.id)) return false;
      seenCard.add(card.id);
      return true;
    })
    .map((card) => {
      const chapterScope: "work" | "chapter" = "chapter";
      return briefCardSet && briefCardSet.has(card.id) ? { ...card, scope: chapterScope } : card;
    });

  const targetWords = req.targetWords ?? workMeta?.settings.targetWords ?? 3000;
  const grade = req.grade ?? workMeta?.grade ?? "standard";
  const prevModeSetting = workMeta?.settings.previousTextMode ?? "auto";
  const inputBudget = options.inputBudget ?? DEFAULT_INPUT_BUDGET;
  const continueText = existingPrefix
    ? [
        "【半章断点续写指令】",
        "以下为本章已写前缀的末尾锚点（完整前缀已锁定不可改动）。请紧接最后一句无缝续写后半段，不要复述已有段落，补足冲突推进与章末钩子：",
        "",
        existingPrefix.slice(-CONTINUATION_ANCHOR_CHARS),
      ].join("\n")
    : undefined;
  const continueTokens = continueText ? Math.ceil(continueText.length / 2) : 0;
  const contextBudget = Math.max(800, inputBudget - continueTokens);
  let appliedCardIds: string[] = [];

  const { packet, diagnostics } = buildChapterContextWithDiagnostics({
    chapterId: req.chapterId,
    position,
    outlineText,
    outlineSource: resolvedPlan.outlineSource,
    authorNote: req.note,
    brief: req.brief,
    previousSummary: prevSummary,
    previousBody,
    bookPlan: buildBookPlanContext(workMeta?.title, plan, resolvedPlan, pace),
    referenceCards,
    previousHandoff: prevHandoff,
    bible,
    view,
    hits,
    recentSummaries: bible.chapters
      .filter((c) => c.position < position)
      .slice(-10)
      .map((c) => ({ position: c.position, summary: c.summary })),
    extraRetrievalTerms: [...resolvedPlan.involvedEntities, ...resolvedPlan.payoffThreads],
    budget: contextBudget,
    previousTextMode: resolvePreviousTextMode(prevModeSetting, grade),
    onIncludedCards: (ids) => {
      appliedCardIds = ids;
    },
  });

  if (continueText) {
    packet.suffix.push({
      id: "continue-prefix",
      layer: 0,
      text: continueText,
      required: true,
      tokens: continueTokens,
      reason: "半章断点续写末尾锚点",
      source: { kind: "chapter", ref: `${req.chapterId}:tail` },
    });
    packet.estimate += continueTokens;
  }

  return {
    packet,
    diagnostics,
    resolvedPlan,
    targetWords,
    position,
    outlineText,
    grade,
    pace,
    appliedCardIds,
    existingPrefix,
    existingTitle: parsedChapter?.meta.title || resolvedPlan.outlineItem?.title || req.chapterId,
    derivedFrom,
  };
}

export async function prepareChapterContext(
  ctx: RunCtx<ChapterReq, ChapterPipelineState>,
  bibleStore: ReturnType<typeof createBibleStore>,
): Promise<PreparedChapter> {
  return assembleChapterContext(ctx.target.path, ctx.request, bibleStore, {
    inputBudget: ctx.budget?.inputBudget,
    libraryRoot: ctx.libraryRoot,
  });
}

export async function previewChapterContext(
  workPath: string,
  req: ChapterPreviewReq,
  options: { inputBudget?: number; libraryRoot?: string; lock?: LockService } = {},
): Promise<ContextPreviewResult> {
  const bibleStore = createBibleStore(options.lock ?? createLockService(systemClock));
  const prepared = await assembleChapterContext(workPath, req, bibleStore, options);
  const { resolvedPlan: rp } = prepared;
  return {
    chapterId: req.chapterId,
    position: prepared.position,
    title: prepared.existingTitle ?? req.chapterId,
    targetWords: prepared.targetWords,
    grade: prepared.grade,
    pace: prepared.pace,
    outlineSource: rp.outlineSource,
    ...(rp.volume
      ? {
          volumeTitle: /^第[\d一二三四五六七八九十百]+卷/.test(rp.volume.title)
            ? rp.volume.title
            : `第${rp.volume.volume}卷 ${rp.volume.title}`,
        }
      : {}),
    ...(rp.act ? { actTitle: rp.act.title } : {}),
    ...(rp.actProgress
      ? { actProgress: `第 ${rp.actProgress.index}/${rp.actProgress.total} 章` }
      : {}),
    ...(rp.nextChapter
      ? { nextChapterTitle: `第${rp.nextChapter.position}章 ${rp.nextChapter.title}` }
      : {}),
    diagnostics: prepared.diagnostics,
  };
}
