import { AppError } from "@zhizhang/core/errors";
import { arr, bool, int, lit, num, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import type {
  AuditFinding,
  Bible,
  BibleOp,
  BibleView,
  Entity,
  EntityTimelineResult,
  MemoryRollup,
  PendingItem,
  Provenance,
} from "@zhizhang/fanqie/bible";
import type { WorkMeta } from "@zhizhang/fanqie/storage";
import type { ChapterRowView, FanqieSnapshotDelta } from "@zhizhang/fanqie/view";
import type {
  CandidateView,
  ContextPreviewResult,
  PreviewLegacyWorkResult,
  StaleDownstreamCandidate,
  WorkPlanView,
  WorkSummary,
} from "@zhizhang/fanqie";
import { defineCommand, idField } from "./spec.js";
import type { ReferenceBindingView } from "./views.js";

const grade = lit("economy", "standard", "premium");

const BIBLE_OP_TYPES = [
  "entity.upsert",
  "state.add",
  "thread.upsert",
  "knowledge.set",
  "chapter.record",
  "rollup.upsert",
] as const;

const BIBLE_OP_KEYS: Record<(typeof BIBLE_OP_TYPES)[number], string> = {
  "entity.upsert": "entity",
  "state.add": "entry",
  "thread.upsert": "thread",
  "knowledge.set": "row",
  "chapter.record": "record",
  "rollup.upsert": "rollup",
};

/** 设定集增量只做结构校验（类型 + 载荷对象），字段语义由设定集存储在写入时裁定。 */
const bibleOp: Parser<BibleOp> = (value, at = "$") => {
  const shape = obj({ type: lit(...BIBLE_OP_TYPES) }, { strict: false })(value, at);
  const key = BIBLE_OP_KEYS[shape.type];
  const payload: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new AppError("input.invalid", `${at}.${key}: expected object`, { path: `${at}.${key}` });
  }
  return value as BibleOp;
};

const provenance: Parser<Provenance> = obj({
  source: lit("plan", "ledger", "author"),
  run: opt(str()),
  chapter: opt(int({ min: 1 })),
  at: str({ min: 1 }),
});

const decision: Parser<"accept" | "reject" | { edit: BibleOp }> = (value, at = "$") =>
  value === "accept" || value === "reject" ? value : obj({ edit: bibleOp })(value, at);

const actInput = obj(
  {
    id: opt(str({ min: 1, max: 80 })),
    title: str({ min: 1, max: 200 }),
    startChapter: opt(int({ min: 1 })),
    endChapter: opt(int({ min: 1 })),
    goal: str({ max: 2000 }),
    escalation: opt(str({ max: 2000 })),
    climax: opt(str({ max: 2000 })),
    status: opt(lit("planned", "writing", "completed")),
  },
  { strict: false },
);

const volumeInput = obj(
  {
    volume: int({ min: 1 }),
    title: str({ min: 1, max: 200 }),
    summary: str({ max: 4000 }),
    startChapter: int({ min: 1 }),
    endChapter: int({ min: 1 }),
    entryCondition: opt(str({ max: 1000 })),
    exitGoal: opt(str({ max: 1000 })),
    acts: opt(arr(actInput, { max: 40 })),
  },
  { strict: false },
);

const outlineInput = obj(
  {
    position: int({ min: 1 }),
    volume: opt(int({ min: 1 })),
    actId: opt(str({ min: 1, max: 80 })),
    title: str({ min: 1, max: 200 }),
    synopsis: str({ max: 4000 }),
    conflict: str({ max: 2000 }),
    hook: str({ max: 2000 }),
    emotionBeat: opt(str({ max: 500 })),
    involvedEntities: opt(arr(str({ max: 120 }), { max: 30 })),
    payoffThreads: opt(arr(str({ max: 200 }), { max: 30 })),
  },
  { strict: false },
);

export const FANQIE_COMMAND_SPECS = {
  "fanqie.snapshot": defineCommand<FanqieSnapshotDelta>()({
    input: obj({ work: idField, since: opt(str()) }),
    access: "read",
  }),
  "fanqie.chapter.list": defineCommand<{ rows: ChapterRowView[] }>()({
    input: obj({ work: idField }),
    access: "read",
  }),
  "fanqie.chapter.get": defineCommand<{
    id: string;
    title: string;
    body: string;
    revision: string;
    status: string;
  }>()({
    input: obj({ work: idField, chapter: idField }),
    access: "read",
  }),
  "fanqie.chapter.save": defineCommand<{ revision: string; row: ChapterRowView }>()({
    input: obj({
      work: idField,
      chapter: idField,
      base: str(),
      body: str({ max: 2_000_000 }),
      title: opt(str({ max: 100, trim: true })),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.finalize": defineCommand<{ status: "final" }>()({
    input: obj({ work: idField, chapter: idField, base: opt(str()) }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.chapter.createFromOutline": defineCommand<{
    id: string;
    title: string;
    revision: string;
    row: ChapterRowView;
  }>()({
    input: obj({ work: idField, position: int({ min: 1 }), chapterId: opt(idField) }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.plan.get": defineCommand<WorkPlanView>()({
    input: obj({ work: idField }),
    access: "read",
  }),
  "fanqie.plan.save": defineCommand<WorkPlanView>()({
    input: obj({
      work: idField,
      volumes: opt(arr(volumeInput, { max: 50 })),
      outlines: opt(arr(outlineInput, { max: 2000 })),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.context.preview": defineCommand<ContextPreviewResult>()({
    input: obj({
      work: idField,
      chapterId: idField,
      position: opt(str({ max: 20 })),
      note: opt(str({ max: 4000 })),
      grade: opt(grade),
      targetWords: opt(int({ min: 500, max: 20000 })),
      continueFromExisting: opt(bool),
      previousCandidateId: opt(idField),
      brief: opt(
        obj({
          goal: opt(str({ max: 1000 })),
          agreedBeats: opt(arr(str({ max: 400 }), { max: 20 })),
          mustKeepQuotes: opt(arr(str({ max: 500 }), { max: 20 })),
          avoidPatterns: opt(arr(str({ max: 400 }), { max: 20 })),
          boundCardIds: opt(arr(str({ min: 1, max: 120 }), { max: 20 })),
        }),
      ),
    }),
    access: "read",
  }),
  "fanqie.candidate.list": defineCommand<{ candidates: CandidateView[] }>()({
    input: obj({ work: idField, chapter: opt(idField) }),
    access: "read",
  }),
  "fanqie.candidate.get": defineCommand<{
    id: string;
    chapterId: string;
    title: string;
    body: string;
    wordCount: number;
  }>()({
    input: obj({ work: idField, chapter: idField, candidateId: idField }),
    access: "read",
  }),
  "fanqie.candidate.accept": defineCommand<{
    revision: string;
    staleDownstreamCandidates?: StaleDownstreamCandidate[];
  }>()({
    input: obj({ work: idField, chapter: idField, candidateId: idField, base: str() }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.candidate.reject": defineCommand<{ candidateId: string; rejectedAt: string }>()({
    input: obj({
      work: idField,
      chapter: idField,
      candidateId: idField,
      reason: opt(str({ max: 2000 })),
    }),
    access: "write",
    refresh: "chapter",
  }),
  "fanqie.work.list": defineCommand<{ works: WorkSummary[] }>()({
    input: obj({ root: idField }),
    access: "read",
  }),
  "fanqie.work.get": defineCommand<WorkMeta>()({
    input: obj({ work: idField }),
    access: "read",
  }),
  "fanqie.work.create": defineCommand<{ workPath: string }>()({
    input: obj({
      root: idField,
      title: str({ min: 1, max: 100, trim: true }),
      premise: str({ max: 20000 }),
      grade,
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.work.previewLegacy": defineCommand<PreviewLegacyWorkResult>()({
    input: obj({ root: idField, sourcePath: idField, sourceKind: lit("single_txt", "folder") }),
    access: "read",
  }),
  "fanqie.work.importLegacy": defineCommand<{
    workPath: string;
    chapterCount: number;
    totalWords: number;
    backupDir: string;
  }>()({
    input: obj({
      root: idField,
      title: str({ min: 1, max: 100, trim: true }),
      sourcePath: idField,
      sourceKind: lit("single_txt", "folder"),
      grade: opt(grade),
      chapterStatus: opt(lit("drafted", "final")),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.work.settings": defineCommand<WorkMeta>()({
    input: obj({
      work: idField,
      grade: opt(grade),
      profile: opt(idField),
      requireEditorPass: opt(bool),
      targetWords: opt(int({ min: 500, max: 20000 })),
      previousTextMode: opt(lit("auto", "full", "tail")),
      publishedThrough: opt(str({ max: 60 })),
      dailyTargetChars: opt(num({ min: 500, max: 50000 })),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.book.export": defineCommand<{ outPath: string; chapterCount: number }>()({
    input: obj({ work: idField, format: lit("txt", "docx"), finalOnly: bool, outPath: idField }),
    access: "read",
  }),
  "fanqie.bible.get": defineCommand<Bible>()({
    input: obj({ work: idField }),
    access: "read",
  }),
  "fanqie.bible.view": defineCommand<BibleView>()({
    input: obj({ work: idField, position: int({ min: 1 }) }),
    access: "read",
  }),
  "fanqie.bible.propose": defineCommand<{ items: PendingItem[] }>()({
    input: obj({ work: idField, ops: arr(bibleOp, { max: 200 }), from: provenance }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.decide": defineCommand<{ ok: true }>()({
    input: obj({ work: idField, id: idField, decision }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.audit": defineCommand<{ findings: AuditFinding[] }>()({
    input: obj({ work: idField, upTo: int({ min: 1 }) }),
    access: "read",
  }),
  "fanqie.bible.trace": defineCommand<EntityTimelineResult>()({
    input: obj({
      work: idField,
      query: str({ min: 1, max: 120 }),
      includeBody: opt(bool),
      maxBodyHits: opt(int({ min: 1, max: 100 })),
    }),
    access: "read",
  }),
  "fanqie.bible.updateEntityLocks": defineCommand<Entity>()({
    input: obj({
      work: idField,
      entityId: idField,
      locked: arr(str({ max: 400 }), { max: 50 }),
    }),
    access: "write",
    refresh: "bible",
  }),
  "fanqie.bible.upsertRollup": defineCommand<MemoryRollup>()({
    input: obj({
      work: idField,
      rollup: obj({
        id: idField,
        scope: lit("act", "volume"),
        volume: int({ min: 1 }),
        actId: opt(str({ max: 80 })),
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
      work: idField,
      sourceId: idField,
      cardIds: opt(arr(idField, { max: 200 })),
      scope: opt(lit("work", "chapter")),
      chapterId: opt(idField),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.reference.list": defineCommand<{ bindings: ReferenceBindingView[] }>()({
    input: obj({ work: idField }),
    access: "read",
  }),
};
