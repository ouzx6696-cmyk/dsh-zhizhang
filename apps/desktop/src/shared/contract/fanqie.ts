import { arr, bool, int, lit, obj, opt, str, record } from "@zhizhang/core/schema";
import { SERIAL_SPECS } from "./serial.js";
import { EXCHANGE_SPECS } from "./exchange.js";
import type {
  AuditFinding,
  Bible,
  BibleView,
  DecideManyResult,
  Entity,
  EntityTimelineResult,
  MemoryRollup,
  PendingItem,
} from "@zhizhang/fanqie/bible";
import { WritingProfileSchema } from "@zhizhang/fanqie/schemas";
import type { WorkMeta } from "@zhizhang/fanqie/storage";
import type { ChapterRowView, FanqieSnapshotDelta } from "@zhizhang/fanqie/view";
import type {
  CandidateView,
  ChapterHistorySnapshot,
  ContextPreviewResult,
  MergeChaptersResult,
  PreviewLegacyWorkResult,
  StaleDownstreamCandidate,
  WorkInspectResult,
  WorkPlanView,
} from "@zhizhang/fanqie";
import {
  bibleOpField,
  decisionField,
  outlineInputField,
  provenanceField,
  volumeInputField,
  workGradeField,
  workScaleField,
  writingBriefField,
} from "./fanqie-schemas.js";
import { defineCommand, idField, pathField } from "./spec.js";
import type { ReferenceBindingView } from "./views.js";

export const FANQIE_COMMAND_SPECS = {
  ...SERIAL_SPECS,
  ...EXCHANGE_SPECS,
  "fanqie.work.protection": defineCommand<WorkMeta>()({
    input: obj({
      work: pathField,
      publishedThrough: str({ max: 60 }),
      scheduledLocks: arr(idField, { max: 10000 }),
      confirmed: bool,
      expectedProtection: obj({
        publishedThrough: str({ max: 60 }),
        scheduledLocks: arr(idField, { max: 10000 }),
      }),
    }),
    access: "write",
    refresh: "rows",
    extraRefresh: ["chapter"],
  }),
  "fanqie.work.metadata": defineCommand<WorkMeta>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
  "fanqie.chapter.previewMerge": defineCommand<
    Awaited<ReturnType<typeof import("@zhizhang/fanqie").commands.previewMergeChapters>>
  >()({
    input: obj({
      work: pathField,
      chapterIds: arr(idField, { max: 20 }),
      title: opt(str({ max: 100, trim: true })),
      renumberSubsequent: opt(bool),
    }),
    access: "read",
  }),
  "fanqie.snapshot": defineCommand<FanqieSnapshotDelta>()({
    input: obj({ work: pathField, since: opt(str()) }),
    access: "read",
  }),
  "fanqie.chapter.get": defineCommand<{
    id: string;
    title: string;
    body: string;
    revision: string;
    status: string;
  }>()({
    input: obj({ work: pathField, chapter: idField }),
    access: "read",
  }),
  "fanqie.chapter.history": defineCommand<{
    snapshots: ChapterHistorySnapshot[];
    fileName?: string;
    title?: string;
    body?: string;
    revision?: string;
    savedAt?: number;
  }>()({
    input: obj({ work: pathField, chapter: idField, snapshot: opt(str({ min: 1, max: 160 })) }),
    access: "read",
  }),
  "fanqie.chapter.save": defineCommand<{ revision: string; row: ChapterRowView }>()({
    input: obj({
      work: pathField,
      chapter: idField,
      base: str(),
      body: str({ max: 2_000_000 }),
      title: opt(str({ max: 100, trim: true })),
      createOnly: opt(bool),
      allowEmpty: opt(bool),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.reopen": defineCommand<ChapterRowView>()({
    input: obj({ work: pathField, chapter: idField, base: str({ min: 1, trim: true }) }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.review": defineCommand<{
    status: "reviewed";
    verdict: "pass" | "revise" | "reject";
    revision: string;
  }>()({
    input: obj({
      work: pathField,
      chapter: idField,
      verdict: lit("pass", "revise", "reject"),
      quotes: opt(arr(str({ max: 400 }), { max: 20 })),
      base: str({ min: 1, trim: true }),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.finalize": defineCommand<{ status: "final"; revision: string }>()({
    input: obj({ work: pathField, chapter: idField, base: str({ min: 1, trim: true }) }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.createFromOutline": defineCommand<{
    id: string;
    title: string;
    revision: string;
    row: ChapterRowView;
  }>()({
    input: obj({ work: pathField, position: int({ min: 1 }), chapterId: opt(idField) }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.chapter.merge": defineCommand<MergeChaptersResult>()({
    input: obj({
      expectedRevisions: opt(record(str({ min: 1, max: 128 }))),
      work: pathField,
      chapterIds: arr(idField, { max: 20 }),
      title: opt(str({ max: 100, trim: true })),
      renumberSubsequent: opt(bool),
    }),
    access: "write",
    refresh: "rows",
    extraRefresh: ["chapter", "bible"],
  }),
  "fanqie.plan.get": defineCommand<WorkPlanView>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
  "fanqie.plan.save": defineCommand<WorkPlanView>()({
    input: obj({
      work: pathField,
      volumes: opt(arr(volumeInputField, { max: 50 })),
      baseRevision: opt(str({ min: 64, max: 64 })),
      baseVolumes: opt(arr(volumeInputField, { max: 50 })),
      outlines: opt(arr(outlineInputField, { max: 2000 })),
      baseOutlines: opt(arr(outlineInputField, { max: 2000 })),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.plan.promote": defineCommand<{ proposalId: string; promoted: string[] }>()({
    input: obj({
      work: pathField,
      proposalId: idField,
      revision: str({ min: 64, max: 64 }),
      baseRevision: str({ min: 64, max: 64 }),
    }),
    access: "write",
    refresh: "rows",
    extraRefresh: ["bible"],
  }),
  "fanqie.context.preview": defineCommand<ContextPreviewResult>()({
    input: obj({
      work: pathField,
      chapterId: idField,
      position: opt(str({ max: 20 })),
      note: opt(str({ max: 4000 })),
      grade: opt(workGradeField),
      targetWords: opt(int({ min: 500, max: 20000 })),
      budgetTokens: opt(int({ min: 500, max: 200_000 })),
      maxActHan: opt(int({ min: 500, max: 200_000 })),
      noProse: opt(bool),
      continueFromExisting: opt(bool),
      previousCandidateId: opt(idField),
      brief: opt(writingBriefField),
    }),
    access: "read",
  }),
  "fanqie.candidate.list": defineCommand<{ candidates: CandidateView[] }>()({
    input: obj({ work: pathField, chapter: opt(idField), pendingOnly: opt(bool) }),
    access: "read",
  }),
  "fanqie.candidate.get": defineCommand<{
    revision: string;
    id: string;
    chapterId: string;
    title: string;
    body: string;
    wordCount: number;
  }>()({
    input: obj({ work: pathField, chapter: idField, candidateId: idField }),
    access: "read",
  }),
  "fanqie.candidate.accept": defineCommand<{
    revision: string;
    staleDownstreamCandidates?: StaleDownstreamCandidate[];
  }>()({
    input: obj({
      work: pathField,
      chapter: idField,
      candidateId: idField,
      base: str(),
      candidateRevision: str({ min: 1, max: 128 }),
      mergedBody: opt(str({ min: 1, max: 200000 })),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.candidate.reject": defineCommand<{ candidateId: string; rejectedAt: string }>()({
    input: obj({
      work: pathField,
      chapter: idField,
      candidateId: idField,
      candidateRevision: str({ min: 1, max: 128 }),
      reason: opt(str({ max: 2000 })),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.trial": defineCommand<{ body: string }>()({
    input: obj({
      idea: str({ min: 1, max: 20000, trim: true }),
      task: opt(lit("idea", "scene", "opening", "write", "review")),
      pace: lit("fast", "slow", "steady", "layered"),
    }),
    access: "read",
  }),
  "fanqie.work.create": defineCommand<{ workPath: string }>()({
    input: obj({
      root: pathField,
      title: str({ min: 1, max: 100, trim: true }),
      writing: opt(WritingProfileSchema),
      premise: str({ max: 20000 }),
      openingPace: opt(lit("slow", "fast", "steady", "layered")),
      opening: opt(str({ min: 1, max: 20000 })),
      grade: workGradeField,
      scale: opt(workScaleField),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.work.inspect": defineCommand<WorkInspectResult>()({
    input: obj({
      work: pathField,
      chapterIds: opt(arr(idField, { max: 200 })),
      actId: opt(str({ min: 1, max: 80 })),
      includeSeams: opt(bool),
      includeVoiceBaseline: opt(bool),
      includeOverdueForeshadowing: opt(bool),
      codes: opt(arr(str({ min: 1, max: 40 }), { max: 20 })),
      limit: opt(int({ min: 1, max: 200 })),
    }),
    access: "read",
  }),
  "fanqie.work.previewLegacy": defineCommand<
    PreviewLegacyWorkResult & { snapshotId?: string; sourceHash?: string }
  >()({
    input: obj({
      root: pathField,
      sourcePath: pathField,
      upload: opt(str({ min: 1, max: 22400000 })),
      sourceKind: lit("single_txt", "folder"),
      onDuplicate: opt(lit("refuse", "suffix", "sequential")),
      prefaceMode: opt(lit("file", "merge-into-first", "skip")),
      stripNotes: opt(bool),
      allowEmpty: opt(bool),
    }),
    access: "read",
  }),
  "fanqie.work.importLegacy": defineCommand<{
    workPath: string;
    chapterCount: number;
    totalWords: number;
    backupDir: string;
    extrasCount?: number;
    duplicateCount?: number;
  }>()({
    input: obj({
      root: pathField,
      title: str({ min: 1, max: 100, trim: true }),
      sourcePath: pathField,
      snapshotId: opt(str({ min: 1, max: 64 })),
      sourceKind: lit("single_txt", "folder"),
      grade: opt(workGradeField),
      scale: opt(workScaleField),
      chapterStatus: opt(lit("drafted", "final")),
      onDuplicate: opt(lit("refuse", "suffix", "sequential")),
      prefaceMode: opt(lit("file", "merge-into-first", "skip")),
      stripNotes: opt(bool),
      allowEmpty: opt(bool),
      publishedThrough: opt(str({ max: 60 })),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.work.settings": defineCommand<WorkMeta>()({
    input: obj({
      work: pathField,
      grade: opt(workGradeField),
      scale: opt(workScaleField),
      writing: opt(WritingProfileSchema),
      profile: opt(idField),
      tags: opt(arr(str({ min: 1, max: 40 }), { max: 20 })),
      pinned: opt(bool),
      archived: opt(bool),
      targetTotalWords: opt(int({ min: 1000, max: 20_000_000 })),
      synopsis: opt(str({ max: 1000 })),
      requireEditorPass: opt(bool),
      targetWords: opt(int({ min: 500, max: 20000 })),
      previousTextMode: opt(lit("auto", "full", "tail")),
      publishedThrough: opt(str({ max: 60 })),
      dailyTargetChars: opt(int({ min: 500, max: 50000 })),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.bible.get": defineCommand<Bible>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
  "fanqie.bible.view": defineCommand<BibleView>()({
    input: obj({ work: pathField, position: int({ min: 1 }) }),
    access: "read",
  }),
  "fanqie.bible.propose": defineCommand<{ items: PendingItem[] }>()({
    input: obj({ work: pathField, ops: arr(bibleOpField, { max: 200 }), from: provenanceField }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.decide": defineCommand<{ ok: true }>()({
    input: obj({
      work: pathField,
      id: idField,
      decision: decisionField,
      overrideConflict: opt(bool),
    }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.decideMany": defineCommand<DecideManyResult>()({
    input: obj({
      work: pathField,
      ids: arr(idField, { max: 200 }),
      decision: lit("accept", "reject"),
      overrideConflict: opt(bool),
    }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.audit": defineCommand<{ findings: AuditFinding[] }>()({
    input: obj({ work: pathField, upTo: int({ min: 1 }) }),
    access: "read",
  }),
  "fanqie.bible.trace": defineCommand<EntityTimelineResult>()({
    input: obj({
      work: pathField,
      query: str({ min: 1, max: 120 }),
      includeBody: opt(bool),
      maxBodyHits: opt(int({ min: 1, max: 100 })),
    }),
    access: "read",
  }),
  "fanqie.bible.updateEntityLocks": defineCommand<Entity>()({
    input: obj({
      work: pathField,
      entityId: idField,
      locked: arr(str({ max: 400 }), { max: 50 }),
    }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.upsertRollup": defineCommand<MemoryRollup>()({
    input: obj({
      work: pathField,
      rollup: obj({
        id: idField,
        scope: lit("act", "volume"),
        volume: int({ min: 1 }),
        actId: opt(str({ min: 1, max: 60 })),
        title: str({ min: 1, max: 200 }),
        startChapter: int({ min: 1 }),
        endChapter: int({ min: 1 }),
        summary: str({ max: 4000 }),
        keyTurns: arr(str({ max: 400 }), { max: 20 }),
        openThreads: arr(str({ max: 400 }), { max: 20 }),
      }),
    }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.reference.bind": defineCommand<{ work: string; sourceId: string; boundCount: number }>()({
    input: obj({
      work: pathField,
      sourceId: idField,
      cardIds: opt(arr(idField, { max: 200 })),
      scope: opt(lit("work", "chapter")),
      chapterId: opt(idField),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.reference.list": defineCommand<{ bindings: ReferenceBindingView[] }>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
};
