import { toLayerDiagnostic } from "./layers.js";
import { finalizeContext } from "./finalize.js";
import { resolveReaderPromise, checkpointPrompt } from "./reader-promise.js";
import { openingGuide } from "../domain/opening.js";
import { mapFiles, sha256 } from "@zhizhang/core/fs";
import { estimateTokensRaw } from "@zhizhang/core/model";
import { readChapter } from "../commands/chapter.js";
import { verifyNativeSamples } from "../bible/samples.js";
import { chapterSnapshot, previousHanCount } from "./snapshot.js";
import { writingPlan } from "./boundary.js";
import { contextVersions, sourceContent, type ContextProof } from "./proof.js";
import { describeSources } from "./sources.js";
import { assertChapterPlanRevision } from "../commands/plan-version.js";

import { DEFAULT_TARGET_WORDS, resolvePreviousTextMode } from "../domain/draft-rules.js";
import { parsePublishedPosition } from "../domain/lifecycle.js";
import { resolveChapterPlan } from "../domain/plan.js";
import {
  countHan,
  TAKEOVER_PUBLISHED_MIN,
  VOICE_BASELINE_MIN_CHAPTERS,
  VOICE_BASELINE_WINDOW,
} from "../domain/rules.js";
import {
  computeVoiceBaseline,
  findOverdueForeshadowing,
  type VoiceBaselineCard,
} from "../domain/voice-baseline.js";

import {
  buildChapterContextWithDiagnostics,
  formatHandoffNatural,
  type ActProseChapter,
} from "./builder.js";
import { loadEarlyChaptersForContext } from "./early-retrieval.js";
import {
  detectAiCollapsedCastNames,
  lintL0NativeSamples,
  type ContextCompileWarnings,
} from "./l0-lint.js";

import { resolveWorkPace } from "./pace-resolve.js";
import {
  buildBookPlanContext,
  type ChapterContextRequest,
  type ContextOptions,
  type PreparedChapter,
} from "./prepare-types.js";

const DEFAULT_CONTEXT_TOKENS = 16_000;
const CONTINUATION_ANCHOR_CHARS = 500;

export async function assembleChapterContext(
  workPath: string,
  req: ChapterContextRequest,
  options: ContextOptions = {},
): Promise<PreparedChapter> {
  const {
    workMeta,
    chapterRaw,
    storedBible,
    chapters,
    plan,
    referenceCards,
    serial,
    revision,
    position,
    bibleStore,
    parsedChapter,
    existingPrefix,
    previousRows,
    previous,
    trial,
    trialPrevious,
    boundary,
    priorRows,
    previousBody,
    derivedFrom,
    bible,
    view,
    exclusions,
  } = await chapterSnapshot(workPath, req, options);
  const selectedPace = workMeta.writing?.pace || plan.card?.pace;
  const purpose = req.purpose ?? "draft";
  const targetText = purpose === "review" || purpose === "revise" ? parsedChapter?.body : undefined;
  const resolved = resolveChapterPlan({
    position,
    volumes: plan.volumes,
    outlines: plan.outlines,
    chapterOverride: parsedChapter?.meta.outline,
    fallbackText: `章节 ${req.chapterId}`,
  });
  const resolvedPlan = purpose === "plan" ? resolved : writingPlan(resolved);
  const outlineText = resolvedPlan.outlineText || `章节 ${req.chapterId}`;

  const pace = selectedPace ?? (await resolveWorkPace(workPath));

  const actStart = resolvedPlan.act?.startChapter ?? Math.max(1, position - 6);
  const minActPos = Math.min(position - 1, actStart);
  const useFormalPrevSummary = !trialPrevious;
  const prevRecord = bible.chapters.find((c) => c.position === position - 1);
  const prevSummary =
    useFormalPrevSummary && prevRecord?.position === position - 1 ? prevRecord.summary : undefined;
  const prevHandoff =
    useFormalPrevSummary && prevRecord?.position === position - 1
      ? formatHandoffNatural(prevRecord.handoff, prevRecord.hook, prevRecord.emotion)
      : undefined;

  const scanCorpus = [
    outlineText,
    req.note ?? "",
    req.brief?.goal ?? "",
    ...(req.brief?.agreedBeats ?? []),
    ...resolvedPlan.involvedEntities,
    ...(resolvedPlan.outlineItem?.characters ?? []),
    ...(resolvedPlan.outlineItem?.rules ?? []),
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
  const targetBlockText = targetText
    ? `【目标章原文 · 仅供审读修订，不作前文事实】\n${targetText}`
    : undefined;
  const contextBudget = Math.max(
    0,
    contextTokens - continueTokens - estimateTokensRaw(targetBlockText ?? ""),
  );
  let appliedCardIds: string[] = [];

  // Load current-act prior chapters (for monotonic L2 progressive degradation) & last-10 voice baseline
  const actPriorRows = [
    ...priorRows.filter((c) => c.position >= minActPos && !trial.has(c.position)),
    ...[...trial.values()].filter((r) => r.position >= minActPos),
  ].sort((a, b) => a.position - b.position);
  const voiceRows =
    !trial.size && priorRows.length >= VOICE_BASELINE_MIN_CHAPTERS
      ? priorRows.slice(-VOICE_BASELINE_WINDOW)
      : [];

  const samplePositions = new Set(bible.style.nativeSamples?.map((s) => s.chapter));
  const sampleRows = priorRows.filter((r) => samplePositions.has(r.position));
  const bodyLoadIds = new Set<string>([
    ...sampleRows.map((r) => r.id),
    ...actPriorRows.map((r) => r.id),
    ...voiceRows.map((r) => r.id),
  ]);
  const loadedBodyMap = new Map<string, { title: string; body: string }>();
  if (!trialPrevious && previous && previousBody !== undefined) {
    loadedBodyMap.set(previous.id, { title: previous.title, body: previousBody });
  }
  for (const row of trial.values()) loadedBodyMap.set(row.id, row);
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
  const samples = verifyNativeSamples(
    bible.style,
    sampleRows.map((r) => ({
      position: r.position,
      revision: r.revision,
      text: loadedBodyMap.get(r.id)?.body ?? "",
    })),
  );
  const rawVoiceSamples = (bible.style.voiceSamples ?? []).map((s) => s.trim()).filter(Boolean);
  // Legacy books only stored free-form voiceSamples.  Keep them working unless
  // this book has adopted source-backed nativeSamples; once sources exist,
  // only verified native samples enter L0.
  const useNativeSamples = (bible.style.nativeSamples?.length ?? 0) > 0;
  const voiceSamples = useNativeSamples ? samples.verified.map((s) => s.quote) : rawVoiceSamples;
  if (useNativeSamples && samples.pending.length)
    exclusions.push(`已排除 ${samples.pending.length} 条来源未核实或过期样段`);
  bible.style = {
    ...bible.style,
    voiceSamples,
    ...(useNativeSamples ? { nativeSamples: samples.verified } : {}),
  };
  const previousHan = await previousHanCount(
    workPath,
    priorRows,
    loadedBodyMap,
    [...trial.values()].reduce((n, r) => n + countHan(r.body), 0),
  );
  const guide = openingGuide({
    position,
    pace,
    genre: plan.card?.genre,
    hasSample: voiceSamples.length > 0,
    continuing: Boolean(existingPrefix),
    previousHan,
  });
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
  const continuity: string[] = [];
  if (position > 1) {
    if (!trialPrevious && !previous)
      continuity.push(`缺第 ${position - 1} 章，先核对章序，勿用更早正文冒充上章。`);
    else if (!previousBody?.trim()) continuity.push("上章为空稿，先核对采用稿。");
    else if (trialPrevious) continuity.push("沿候选暂续，仅供多章试读，不得记入正式账。");
    else if (previous && previous.status !== "final" && previous.position > publishedPos)
      continuity.push("上章尚未定稿，正式连载先确认采用版本。");
    if (!trialPrevious && previousRows.length > 1)
      continuity.push("上章有同号版本，须核对采用顺序。");
    if (position === actStart && resolvedPlan.act && bible.hotState?.asOfChapter !== position - 1)
      continuity.push("跨幕前请核对上幕实际结算和热态账。");
  }
  const compileWarnings: ContextCompileWarnings = {
    continuity,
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
    existingRows: priorRows,
    boundary,
    indexAlreadySynced: true,
    ...(options.readonly ? { readonly: true } : {}),
  });

  const promise = await resolveReaderPromise(workPath, plan.card);
  const { packet, diagnostics } = buildChapterContextWithDiagnostics({
    archives: serial.archives.filter((a) => a.endChapter <= boundary),
    checkpoint: checkpointPrompt(position, plan.outlines, plan.card),
    continuation: Boolean(existingPrefix),
    chapterId: req.chapterId,
    position,
    purpose: req.purpose ?? "draft",
    ...(resolvedPlan.outlineItem?.rhythmIntent
      ? { rhythmIntent: resolvedPlan.outlineItem.rhythmIntent }
      : {}),
    outlineText,
    outlineSource: resolvedPlan.outlineSource,
    authorNote:
      [
        req.note,
        trialPrevious ? "前章为未采纳候选稿，仅供本分支试写，不能作为已确认事实。" : undefined,
        purpose === "draft" ? guide.guide : undefined,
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
    bookPlan: {
      ...buildBookPlanContext(workMeta?.title, plan, resolvedPlan, selectedPace),
      readerPromise: promise ? promise.text + (promise.truncated ? "…（节选）" : "") : undefined,
      promiseSource: promise?.source,
      writing: workMeta?.writing,
    },
    referenceCards,
    previousHandoff: prevHandoff,
    bible,
    view,
    hits,
    recentSummaries: bible.chapters
      .filter((c) => c.position < position && !trial.has(c.position))
      .sort((a, b) => a.position - b.position)
      .slice(-15)
      .map((c) => ({ position: c.position, summary: c.summary })),
    earlyChapters: earlyChapters.length > 0 ? earlyChapters : undefined,
    extraRetrievalTerms,
    budget: contextBudget,
    previousTextMode: resolvePreviousTextMode(prevModeSetting, grade),
    onIncludedCards: (ids) => {
      appliedCardIds = ids;
    },
  });

  if (targetBlockText) {
    const block = {
      id: "review-target",
      layer: 0 as const,
      text: targetBlockText,
      tokens: estimateTokensRaw(targetBlockText),
      required: true,
      reason: "审读与修订目标原文",
      source: { kind: "chapter" as const, ref: req.chapterId },
    };
    packet.suffix.push(block);
    diagnostics.layers.push({ ...toLayerDiagnostic(block, "suffix") });
  }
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

  diagnostics.promiseSource = promise?.source;
  finalizeContext(
    packet,
    diagnostics,
    contextTokens,
    position,
    Boolean(previousBody?.trim()),
    !trialPrevious && previousRows.length > 1,
    [
      ...serial.blockers,
      ...(purpose === "review" || purpose === "plan"
        ? ["审读和规划包仅供参考，请用 draft 或 revise 装包后暂存。"]
        : []),
      ...(purpose === "revise" && !targetText?.trim() ? ["缺少待修订正文。"] : []),
    ],
  );

  await assertChapterPlanRevision(workPath, position, revision);
  const targetHash = chapterRaw === undefined ? null : sha256(chapterRaw);
  const trialIds = new Map([...trial.values()].map((row) => [row.id, row]));
  for (const doc of earlyChapters) {
    const row = priorRows.find((row) => row.id === doc.chapter);
    if (row && doc.body) loadedBodyMap.set(row.id, { title: row.title, body: doc.body });
  }
  const contextProof: ContextProof | undefined = diagnostics.canStage
    ? {
        ...contextVersions(workPath, workMeta, storedBible),
        sessionId: options.sessionId,
        chapterId: req.chapterId,
        position,
        targetHash,
        planRevision: revision,
        continuation: Boolean(existingPrefix),
        branchId: serial.branchId,
        branchRevision: serial.revision,
        requestId: serial.requestId,
        archivesRevision: sha256(JSON.stringify(serial.archives)),
        sources: [...loadedBodyMap].map(([chapterId, doc]) => ({
          chapterId,
          candidateId: trialIds.get(chapterId)?.candidateId,
          revision: trialIds.get(chapterId)?.revision,
          content: sourceContent(doc),
        })),
      }
    : undefined;
  const sources = describeSources(packet);
  return {
    contextProof,
    sources,
    boundary,
    opening: guide.opening,
    continuation: guide.continuation,
    exclusions,
    planRevision: revision,
    packet,
    diagnostics,
    resolvedPlan,
    targetWords,
    position,
    outlineText,
    grade,
    pace,
    appliedCardIds,
    targetHash,
    existingPrefix,
    existingTitle: parsedChapter?.meta.title || resolvedPlan.outlineItem?.title || req.chapterId,
    derivedFrom,
  };
}
