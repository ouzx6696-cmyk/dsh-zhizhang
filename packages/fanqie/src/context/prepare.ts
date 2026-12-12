import { openingGuide } from "../domain/opening.js";
import path from "node:path";
import type { ContextPacket } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import {
  mapFiles,
  readJson,
  readTextIfExists,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { estimateTokensRaw } from "@zhizhang/core/model";
import { createBibleStore } from "../bible/store.js";
import { readCandidate } from "../commands/candidate.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { readWorkPlan } from "../commands/plan.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../domain/chapter.js";
import { DEFAULT_TARGET_WORDS, resolvePreviousTextMode } from "../domain/draft-rules.js";
import type { DerivedFrom, WritingBrief } from "../domain/draft-schemas.js";
import { parsePublishedPosition } from "../domain/lifecycle.js";
import type { BookPace } from "../domain/pace.js";
import { resolveChapterPlan, type ResolvedChapterPlan } from "../domain/plan.js";
import {
  TAKEOVER_PUBLISHED_MIN,
  VOICE_BASELINE_MIN_CHAPTERS,
  VOICE_BASELINE_WINDOW,
} from "../domain/rules.js";
import {
  computeVoiceBaseline,
  findOverdueForeshadowing,
  type VoiceBaselineCard,
} from "../domain/voice-baseline.js";
import { WorkMetaSchema } from "../storage/work.js";
import {
  buildChapterContextWithDiagnostics,
  formatHandoffNatural,
  type ActProseChapter,
  type BookPlanContext,
  type ContextDiagnostics,
} from "./builder.js";
import { loadEarlyChaptersForContext } from "./early-retrieval.js";
import {
  detectAiCollapsedCastNames,
  lintL0NativeSamples,
  type ContextCompileWarnings,
} from "./l0-lint.js";
import { resolveWorkPace } from "./pace-resolve.js";
import { loadChapterReferenceCards } from "./prepare-refs.js";

const DEFAULT_CONTEXT_TOKENS = 16_000;
const CONTINUATION_ANCHOR_CHARS = 500;

export interface ChapterContextRequest {
  chapterId: string;
  position?: number;
  purpose?: "draft" | "review" | "revise" | "plan";
  grade?: "economy" | "standard" | "premium";
  note?: string;
  brief?: Partial<WritingBrief>;
  targetWords?: number;
  budgetTokens?: number;
  maxActHan?: number;
  noProse?: boolean;
  continueFromExisting?: boolean;
  previousCandidateId?: string;
}

export interface PreparedChapter {
  targetHash: string | null;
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
      ...(act.hookTrigger ? { hookTrigger: act.hookTrigger } : {}),
      ...(act.antagonistAgenda ? { antagonistAgenda: act.antagonistAgenda } : {}),
      ...(act.focalMinorCast ? { focalMinorCast: act.focalMinorCast } : {}),
      ...(act.stateLockIn ? { stateLockIn: act.stateLockIn } : {}),
      ...(act.stateLockOut ? { stateLockOut: act.stateLockOut } : {}),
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

export async function assembleChapterContext(
  workPath: string,
  req: ChapterContextRequest,
  options: {
    contextTokens?: number;
    libraryRoot?: string;
    lock?: LockService;
    readonly?: boolean;
  } = {},
): Promise<PreparedChapter> {
  const bibleStore = createBibleStore(options.lock ?? defaultLockService);
  const chapterFilePath = await resolveResourcePathAsync(
    workPath,
    "chapters",
    `${req.chapterId}.md`,
  );
  const [workMeta, chapterRaw, storedBible, chapters, plan, referenceCards] = await Promise.all([
    readJson(path.join(workPath, "work.json"), WorkMetaSchema),
    readTextIfExists(chapterFilePath),
    bibleStore.read(workPath),
    listChapters(workPath, options.readonly ? { readonly: true } : undefined),
    readWorkPlan(workPath),
    loadChapterReferenceCards(
      workPath,
      req.chapterId,
      options.libraryRoot,
      req.brief?.boundCardIds,
    ),
  ]);
  const fallbackPace: BookPace = plan.card?.pace ?? (await resolveWorkPace(workPath));

  const parsedChapter = chapterRaw ? parseChapterMarkdown(chapterRaw) : undefined;
  const existingPrefix = req.continueFromExisting ? (parsedChapter?.body.trim() ?? "") : undefined;
  if (req.continueFromExisting && (!existingPrefix || existingPrefix.length === 0)) {
    throw new AppError("input.invalid", `当前章节尚无已写正文，无法断点续写：${req.chapterId}`, {
      chapterId: req.chapterId,
    });
  }

  const listedSelf = chapters.find((c) => c.id === req.chapterId);
  const idPos = chapterPositionFromId(req.chapterId);
  const position =
    req.position && req.position > 0
      ? req.position
      : listedSelf && listedSelf.position > 0
        ? listedSelf.position
        : idPos > 0
          ? idPos
          : storedBible.chapters.length + 1;
  const previous = preceding(chapters);
  if (req.previousCandidateId && !previous)
    throw new AppError("input.not_found", "找不到候选稿对应的前章");
  const versions = new Map(chapters.map((row) => [row.id, row.revision]));
  // 过期摘要仍保留在设定集。只有与当前正式稿一致的摘要才可作为写作依据。
  const bible = {
    ...storedBible,
    chapters: storedBible.chapters.filter(
      (record) =>
        record.position < position &&
        versions.get(record.chapter) === record.revision &&
        !(req.previousCandidateId && record.chapter === previous?.id),
    ),
  };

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
  function preceding<T extends { position: number }>(items: readonly T[]): T | undefined {
    let best: T | undefined;
    for (const item of items) {
      if (item.position < position && (!best || item.position > best.position)) best = item;
    }
    return best;
  }
  const prevRecord = preceding(bible.chapters);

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

  const targetWords = req.targetWords ?? workMeta?.settings.targetWords ?? DEFAULT_TARGET_WORDS;
  const grade = req.grade ?? workMeta?.grade ?? "standard";
  const prevModeSetting = workMeta?.settings.previousTextMode ?? "auto";
  const contextTokens = req.budgetTokens ?? options.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
  const continueText = existingPrefix
    ? [
        "【半章断点续写指令】",
        "以下为本章已写前缀的末尾锚点（完整前缀已锁定不可改动）。请紧接最后一句无缝续写后半段，不要复述已有段落，补足冲突推进与章末钩子：",
        "",
        existingPrefix.slice(-CONTINUATION_ANCHOR_CHARS),
      ].join("\n")
    : undefined;
  const continueTokens = continueText ? estimateTokensRaw(continueText) : 0;
  const contextBudget = Math.max(800, contextTokens - continueTokens);
  let appliedCardIds: string[] = [];

  // Load current-act prior chapters (for monotonic L2 progressive degradation) & last-10 voice baseline
  // listChapters returns position order for both SQLite and fallback reads.
  const priorRows = chapters.filter((c) => c.position > 0 && c.position < position);
  const actStart = resolvedPlan.act?.startChapter ?? Math.max(1, position - 6);
  const minActPos = position === actStart && actStart > 1 ? actStart - 1 : actStart;
  const actPriorRows = priorRows.filter((c) => c.position >= minActPos && c.position < position);
  const voiceRows = priorRows
    .filter((row) => !(req.previousCandidateId && row.id === previous?.id))
    .slice(-VOICE_BASELINE_WINDOW);

  const bodyLoadIds = new Set<string>([
    ...actPriorRows.map((r) => r.id),
    ...voiceRows.map((r) => r.id),
  ]);
  const loadedBodyMap = new Map<string, { title: string; body: string }>();
  if (previous && previousBody !== undefined) {
    loadedBodyMap.set(previous.id, { title: previous.title, body: previousBody });
  }
  const toLoad = [...bodyLoadIds].filter((id) => !loadedBodyMap.has(id));
  if (toLoad.length > 0) {
    const docs = await mapFiles(toLoad, async (id) => ({
      id,
      doc: await readChapter(workPath, id).catch(() => undefined),
    }));
    for (const { id, doc } of docs) {
      if (doc) loadedBodyMap.set(id, { title: doc.meta.title || id, body: doc.body });
    }
  }

  const actChapters: ActProseChapter[] = [];
  for (const r of actPriorRows) {
    const loaded = loadedBodyMap.get(r.id);
    if (loaded && loaded.body.trim().length > 0) {
      actChapters.push({
        chapterId: r.id,
        position: r.position,
        title: loaded.title || r.title,
        body: loaded.body,
      });
    }
  }
  let voiceBaseline: VoiceBaselineCard | null = null;
  if (voiceRows.length >= VOICE_BASELINE_MIN_CHAPTERS) {
    const vbBodies = voiceRows
      .map((r) => loadedBodyMap.get(r.id)?.body ?? "")
      .filter((b) => b.trim().length > 0);
    voiceBaseline = computeVoiceBaseline(vbBodies);
  }

  // L0 self-check & dangling reference lint
  const publishedPos = parsePublishedPosition(workMeta?.publishedThrough, chapters);
  const isTakeover = publishedPos >= TAKEOVER_PUBLISHED_MIN;
  const voiceSamples = (bible.style.voiceSamples ?? []).filter((s) => s.trim().length > 0);
  const entityNameSet = new Set<string>();
  for (const e of view.entities) {
    entityNameSet.add(e.id.toLowerCase());
    if (e.name.trim()) entityNameSet.add(e.name.trim().toLowerCase());
    for (const a of e.aliases) {
      if (a.trim()) entityNameSet.add(a.trim().toLowerCase());
    }
  }
  const threadKeySet = new Set<string>();
  for (const t of view.threads) {
    threadKeySet.add(t.id.toLowerCase());
    if (t.title.trim()) threadKeySet.add(t.title.trim().toLowerCase());
  }
  const missingCharacters = resolvedPlan.involvedEntities.filter(
    (name) => name.trim() && !entityNameSet.has(name.trim().toLowerCase()),
  );
  const missingForeshadowing = resolvedPlan.payoffThreads.filter(
    (tid) => tid.trim() && !threadKeySet.has(tid.trim().toLowerCase()),
  );
  const missingOutline =
    resolvedPlan.outlineSource === "none"
      ? [`未在规划中找到第 ${position} 章（${req.chapterId}）章纲，建议先在构盘态排本幕轻章纲`]
      : [];
  const overdueForeshadowing = findOverdueForeshadowing(view.threads, position);
  const sampleHygiene = lintL0NativeSamples(voiceSamples, { isTakeover });
  const aiCollapsedNames = detectAiCollapsedCastNames(view.entities, resolvedPlan.involvedEntities);
  const compileWarnings: ContextCompileWarnings = {
    missingOutline,
    missingCharacters,
    missingForeshadowing,
    overdueForeshadowing,
    sampleHygiene,
    aiCollapsedNames,
    coldStart: voiceSamples.length === 0,
    takeoverPublishedHint: chapters.length >= TAKEOVER_PUBLISHED_MIN && publishedPos === 0,
  };

  const extraRetrievalTerms = [...resolvedPlan.involvedEntities, ...resolvedPlan.payoffThreads];
  const earlyChapters = await loadEarlyChaptersForContext({
    workPath,
    position,
    bible,
    view,
    hits,
    extraTerms: extraRetrievalTerms,
    outlineText,
    existingRows: chapters,
    indexAlreadySynced: true,
    ...(options.readonly ? { readonly: true } : {}),
  });

  const { packet, diagnostics } = buildChapterContextWithDiagnostics({
    chapterId: req.chapterId,
    position,
    ...(req.purpose ? { purpose: req.purpose } : {}),
    ...(resolvedPlan.outlineItem?.rhythmIntent
      ? { rhythmIntent: resolvedPlan.outlineItem.rhythmIntent }
      : {}),
    outlineText,
    outlineSource: resolvedPlan.outlineSource,
    authorNote:
      [
        req.note,
        req.previousCandidateId
          ? "前章为未采纳候选稿，仅供本分支试写，不能作为已确认事实。"
          : undefined,
        !req.purpose || req.purpose === "draft"
          ? openingGuide({
              position,
              pace,
              genre: plan.card?.genre,
              hasSample: voiceSamples.length > 0,
              continuing: req.continueFromExisting,
            }).guide
          : undefined,
      ]
        .filter(Boolean)
        .join("\n") || undefined,
    brief: req.brief,
    previousSummary: prevSummary,
    previousBody,
    ...(actChapters.length > 0 ? { actChapters } : {}),
    ...(req.maxActHan !== undefined ? { maxActHan: req.maxActHan } : {}),
    ...(req.noProse ? { noProse: true } : {}),
    voiceBaseline,
    compileWarnings,
    bookPlan: buildBookPlanContext(workMeta?.title, plan, resolvedPlan, pace),
    referenceCards,
    previousHandoff: prevHandoff,
    bible,
    view,
    hits,
    recentSummaries: bible.chapters
      .filter((c) => c.position < position)
      .sort((a, b) => a.position - b.position)
      .slice(-10)
      .map((c) => ({ position: c.position, summary: c.summary })),
    earlyChapters: earlyChapters.length > 0 ? earlyChapters : undefined,
    extraRetrievalTerms,
    budget: contextBudget,
    previousTextMode: resolvePreviousTextMode(prevModeSetting, grade),
    onIncludedCards: (ids) => {
      appliedCardIds = ids;
    },
  });

  if (continueText) {
    const continueBlock = {
      id: "continue-prefix",
      layer: 0 as const,
      text: continueText,
      required: true,
      tokens: continueTokens,
      reason: "半章断点续写末尾锚点",
      source: { kind: "chapter" as const, ref: `${req.chapterId}:tail` },
    };
    packet.suffix.push(continueBlock);
    packet.estimate += continueTokens;
    diagnostics.budget = contextTokens;
    diagnostics.suffixTokens += continueTokens;
    diagnostics.estimate += continueTokens;
    diagnostics.utilization =
      contextTokens > 0 ? Number((diagnostics.estimate / contextTokens).toFixed(3)) : 0;
    diagnostics.layers.push({
      id: continueBlock.id,
      layer: continueBlock.layer,
      zone: "suffix",
      tokens: continueTokens,
      required: true,
      reason: continueBlock.reason,
      preview: continueText.replace(/\s+/g, " ").trim().slice(0, 160),
    });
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
    targetHash: chapterRaw === undefined ? null : sha256(chapterRaw),
    existingPrefix,
    existingTitle: parsedChapter?.meta.title || resolvedPlan.outlineItem?.title || req.chapterId,
    derivedFrom,
  };
}

export async function previewChapterContext(
  workPath: string,
  req: ChapterContextRequest,
  options: {
    contextTokens?: number;
    libraryRoot?: string;
    lock?: LockService;
    readonly?: boolean;
  } = {},
): Promise<ContextPreviewResult> {
  const prepared = await assembleChapterContext(workPath, req, options);
  return describePreparedContext(req, prepared);
}
export function describePreparedContext(
  req: ChapterContextRequest,
  prepared: PreparedChapter,
): ContextPreviewResult {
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
