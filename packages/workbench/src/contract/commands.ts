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
  BookVolume,
  ChapterOutlineItem,
  commands as fanqieCommands,
  ContextPreviewResult,
  WorkPlanView,
  WritingBrief,
} from "@zhizhang/fanqie";
import type { LedgerMutateResult, LedgerShowResult } from "@zhizhang/toutiao/rules";
import type { ArticleRowView } from "@zhizhang/toutiao/view";

import type {
  ProfileFileView,
  ProfileMethodView,
  ProfileSummaryView,
  ReferenceBindingView,
  TechniqueCardView,
} from "./views.js";

export type {
  ProfileFileView,
  ProfileMethodView,
  ProfileSummaryView,
  ReferenceBindingView,
  TechniqueCardView,
} from "./views.js";

type WorkGrade = "economy" | "standard" | "premium";
type AppMode = "fanqie" | "toutiao";

export interface WorkbenchCommandMap {
  "fanqie.snapshot": {
    input: { work: string; since?: string };
    result: FanqieSnapshotDelta;
    access: "read";
  };
  "fanqie.chapter.list": {
    input: { work: string };
    result: { rows: ChapterRowView[] };
    access: "read";
  };
  "fanqie.chapter.get": {
    input: { work: string; chapter: string };
    result: { id: string; title: string; body: string; revision: string; status: string };
    access: "read";
  };
  "fanqie.chapter.save": {
    input: { work: string; chapter: string; base: string; body: string; title?: string };
    result: { revision: string; row: ChapterRowView };
    access: "write";
  };
  "fanqie.chapter.finalize": {
    input: { work: string; chapter: string; base?: string };
    result: { status: "final" };
    access: "write";
  };
  "fanqie.chapter.createFromOutline": {
    input: { work: string; position: number; chapterId?: string };
    result: { id: string; title: string; revision: string; row: ChapterRowView };
    access: "write";
  };
  "fanqie.plan.get": {
    input: { work: string };
    result: WorkPlanView;
    access: "read";
  };
  "fanqie.plan.save": {
    input: { work: string; volumes?: BookVolume[]; outlines?: ChapterOutlineItem[] };
    result: WorkPlanView;
    access: "write";
  };
  "fanqie.context.preview": {
    input: {
      work: string;
      chapterId: string;
      position?: string;
      note?: string;
      grade?: WorkGrade;
      targetWords?: number;
      continueFromExisting?: boolean;
      previousCandidateId?: string;
      brief?: Partial<WritingBrief>;
    };
    result: ContextPreviewResult;
    access: "read";
  };
  "fanqie.candidate.list": {
    input: { work: string; chapter?: string };
    result: { candidates: Awaited<ReturnType<typeof fanqieCommands.listCandidates>> };
    access: "read";
  };
  "fanqie.candidate.get": {
    input: { work: string; chapter: string; candidateId: string };
    result: Awaited<ReturnType<typeof fanqieCommands.readCandidate>>;
    access: "read";
  };
  "fanqie.candidate.accept": {
    input: { work: string; chapter: string; candidateId: string; base: string };
    result: {
      revision: string;
      staleDownstreamCandidates?: Awaited<
        ReturnType<typeof fanqieCommands.acceptCandidate>
      >["staleDownstreamCandidates"];
    };
    access: "write";
  };
  "fanqie.candidate.reject": {
    input: { work: string; chapter: string; candidateId: string; reason?: string };
    result: { candidateId: string; rejectedAt: string };
    access: "write";
  };
  "fanqie.work.list": {
    input: { root: string };
    result: { works: Awaited<ReturnType<typeof fanqieCommands.listWorks>> };
    access: "read";
  };
  "fanqie.work.get": {
    input: { work: string };
    result: WorkMeta;
    access: "read";
  };
  "fanqie.work.create": {
    input: { root: string; title: string; premise: string; grade: WorkGrade };
    result: { workPath: string };
    access: "write";
  };
  "fanqie.work.previewLegacy": {
    input: { root: string; sourcePath: string; sourceKind: "single_txt" | "folder" };
    result: Awaited<ReturnType<typeof fanqieCommands.previewLegacyWork>>;
    access: "read";
  };
  "fanqie.work.importLegacy": {
    input: {
      root: string;
      title: string;
      sourcePath: string;
      sourceKind: "single_txt" | "folder";
      grade?: WorkGrade;
      chapterStatus?: "drafted" | "final";
    };
    result: { workPath: string; chapterCount: number; totalWords: number; backupDir: string };
    access: "write";
  };
  "fanqie.work.settings": {
    input: {
      work: string;
      grade?: WorkGrade;
      profile?: string;
      requireEditorPass?: boolean;
      targetWords?: number;
      previousTextMode?: "auto" | "full" | "tail";
      publishedThrough?: string;
      dailyTargetChars?: number;
    };
    result: WorkMeta;
    access: "write";
  };
  "fanqie.book.export": {
    input: { work: string; format: "txt" | "docx"; finalOnly: boolean; outPath: string };
    result: { outPath: string; chapterCount: number };
    access: "read";
  };
  "fanqie.bible.get": {
    input: { work: string };
    result: Bible;
    access: "read";
  };
  "fanqie.bible.view": {
    input: { work: string; position: number };
    result: BibleView;
    access: "read";
  };
  "fanqie.bible.propose": {
    input: { work: string; ops: BibleOp[]; from: Provenance };
    result: { items: PendingItem[] };
    access: "write";
  };
  "fanqie.bible.decide": {
    input: { work: string; id: string; decision: "accept" | "reject" | { edit: BibleOp } };
    result: { ok: true };
    access: "write";
  };
  "fanqie.bible.audit": {
    input: { work: string; upTo: number };
    result: { findings: AuditFinding[] };
    access: "read";
  };
  "fanqie.bible.trace": {
    input: { work: string; query: string; includeBody?: boolean; maxBodyHits?: number };
    result: EntityTimelineResult;
    access: "read";
  };
  "fanqie.bible.updateEntityLocks": {
    input: { work: string; entityId: string; locked: string[] };
    result: Entity;
    access: "write";
  };
  "fanqie.bible.upsertRollup": {
    input: { work: string; rollup: Omit<MemoryRollup, "provenance"> };
    result: MemoryRollup;
    access: "write";
  };
  "fanqie.reference.bind": {
    input: {
      work: string;
      sourceId: string;
      cardIds?: string[];
      scope?: "work" | "chapter";
      chapterId?: string;
    };
    result: { work: string; sourceId: string; boundCount: number };
    access: "write";
  };
  "fanqie.reference.list": {
    input: { work: string };
    result: { bindings: ReferenceBindingView[] };
    access: "read";
  };
  "toutiao.articles": {
    input: { root: string };
    result: { rows: ArticleRowView[] };
    access: "read";
  };
  "toutiao.article.create": {
    input: { root: string; genre: string; driver: string };
    result: { articleDir: string };
    access: "write";
  };
  "toutiao.article.transition": {
    input: { articleDir: string; to: string };
    result: { status: string };
    access: "write";
  };
  "toutiao.article.deliver": {
    input: { articleDir: string; title: string; body: string; expectedRevision?: string };
    result: { deliveryPath: string };
    access: "write";
  };
  "toutiao.article.export": {
    input: {
      articleDir: string;
      outPath: string;
      format?: "md" | "txt";
      includeDelivery?: boolean;
    };
    result: { outPath: string; articleId: string; chars: number };
    access: "read";
  };
  "toutiao.draft.get": {
    input: { articleDir: string };
    /** 最新草稿；尚无草稿时 file 为空串。revision 与 toutiao.draft.save 的版本口径一致。 */
    result: { file: string; title: string; body: string; revision: string };
    access: "read";
  };
  "toutiao.draft.save": {
    input: { articleDir: string; title?: string; body: string; revision?: string };
    result: { draftPath: string; revision: string; chars: number };
    access: "write";
  };
  "toutiao.source.register": {
    input: {
      articleDir: string;
      sourceId: string;
      kind: "paste" | "file" | "classic";
      content: string;
    };
    result: { sourceId: string };
    access: "write";
  };
  "toutiao.ledger.show": {
    input: { ledgerPath: string; last?: number };
    result: LedgerShowResult;
    access: "read";
  };
  "toutiao.ledger.add": {
    input: {
      cardPath: string;
      ledgerPath: string;
      articleId?: string;
      status?: string;
      date?: string;
    };
    result: LedgerMutateResult;
    access: "write";
  };
  "toutiao.ledger.status": {
    input: { title: string; to: string; ledgerPath: string; articleId?: string };
    result: LedgerMutateResult;
    access: "write";
  };
  "toutiao.metrics.import": {
    input: { articleId: string; metricsJson: string; ledgerPath: string; url?: string };
    result: LedgerMutateResult;
    access: "write";
  };
  "profiles.list": {
    input: { mode: AppMode };
    result: { mode: string; active: string; profiles: ProfileSummaryView[] };
    access: "read";
  };
  "profiles.detail": {
    input: { mode: AppMode; profile?: string };
    result: { id: string; name: string; files: ProfileFileView[] };
    access: "read";
  };
  "profiles.method": {
    input: { mode: AppMode; profile?: string; id: string };
    result: { method: ProfileMethodView; base_text?: string };
    access: "read";
  };
  "profiles.use": {
    input: { mode: AppMode; profile: string };
    result: { profile: string };
    access: "write";
  };
  "profiles.create": {
    input: {
      mode: AppMode;
      name?: string;
      base?: string;
      note?: string;
      files?: Array<{ id: string; text: string }>;
    };
    result: { profile: string };
    access: "write";
  };
  "profiles.save": {
    input: { mode: AppMode; profile: string; id: string; text: string };
    result: { saved: boolean };
    access: "write";
  };
  "profiles.reset": {
    input: { mode: AppMode; profile: string; id: string };
    result: { reset: boolean };
    access: "write";
  };
  "profiles.rename": {
    input: { mode: AppMode; profile: string; name: string; note?: string };
    result: { profile: string };
    access: "write";
  };
  "profiles.delete": {
    input: { mode: AppMode; profile: string; confirm: boolean };
    result: { deleted: boolean };
    access: "write";
  };
  "library.import": {
    input: { libraryRoot: string; id: string; title: string; content: string };
    result: Awaited<ReturnType<typeof fanqieCommands.importLibrarySource>>;
    access: "write";
  };
  "library.list": {
    input: { libraryRoot: string };
    result: { sources: Awaited<ReturnType<typeof fanqieCommands.listLibrarySources>> };
    access: "read";
  };
  "library.cards": {
    input: { libraryRoot: string; sourceId: string };
    result: { cards: TechniqueCardView[]; report?: string };
    access: "read";
  };
  "library.cards.save": {
    input: { libraryRoot: string; sourceId: string; cards: TechniqueCardView[] };
    result: { cards: TechniqueCardView[] };
    access: "write";
  };
  "library.dissect": {
    input: { libraryRoot: string; sourceId: string; title: string; sourcePath?: string };
    result: { sourceId: string; title: string; cardCount: number; summary: string };
    access: "write";
  };
}

export type WorkbenchCommand = keyof WorkbenchCommandMap;
export type CommandInput<K extends WorkbenchCommand> = WorkbenchCommandMap[K]["input"];
export type CommandResult<K extends WorkbenchCommand> = WorkbenchCommandMap[K]["result"];

export { COMMAND_POLICY, type CommandPolicy, type CommandRefreshScope } from "./policy.js";
