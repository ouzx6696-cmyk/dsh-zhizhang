export interface Provenance {
  source: "plan" | "ledger" | "author";
  run?: string;
  chapter?: number;
  at: string;
}

export interface FactScope {
  basis?: "witnessed" | "reported" | "inferred";
  sourceRevision?: string;
  validFrom?: number;
  /** 最后适用的章节，含本章。 */
  validUntil?: number;
  confirmation?: "pending" | "confirmed" | "invalidated";
}

export interface Evidence {
  basis?: FactScope["basis"];
  revision?: string;
  chapter: number;
  quote: string;
  located: boolean;
}

export interface Entity extends FactScope {
  role?: "core" | "regular" | "exited";
  hiddenCard?: string;
  revealAt?: number;
  id: string;
  kind: "character" | "item" | "place" | "faction" | "rule" | "term";
  name: string;
  aliases: string[];
  matchCase?: boolean;
  summary: string;
  voiceAnchor?: string;
  locked: string[];
  global?: boolean;
  related?: string[];
  provenance: Provenance;
}

export interface StateEntry extends FactScope {
  id: string;
  entity: string;
  field: string;
  value: string;
  since: number;
  until?: number;
  mode: "replace" | "add";
  status: "planned" | "confirmed";
  evidence?: Evidence;
  provenance: Provenance;
}

export interface ThreadBeat {
  chapter: number;
  kind: "plant" | "push" | "pay";
  note: string;
  evidence?: Evidence;
}

export interface Thread extends FactScope {
  id: string;
  title: string;
  kind: "foreshadow" | "mystery" | "promise" | "debt";
  opened: number;
  plannedPayoff?: number;
  closedAt?: number;
  beats: ThreadBeat[];
  status: "open" | "paid" | "dropped";
}

export interface KnowledgeRow extends FactScope {
  id: string;
  fact: string;
  holder: string;
  level: "不知" | "怀疑" | "误认" | "知情" | "公开";
  since: number;
  /** 四层知情边界（第2层）：读者截至本章是否已在正文亲眼见到该线索。 */
  readerSeen?: boolean;
  /** 四层知情边界（第4层）：当场能拿出来逼对手改口/定罪的可核验凭仗。 */
  provableEvidence?: string;
  evidence?: Evidence;
}

export interface ChapterRecord extends FactScope {
  chapter: string;
  position: number;
  revision: string;
  summary: string;
  handoff: {
    ending: string;
    openQuestions: string[];
    positions: Record<string, string>;
    carried: string[];
  };
  hook: string;
  emotion: string;
}

export interface SampleSource {
  chapter: number;
  revision: string;
  context: string;
}

export interface NativeSample extends SampleSource {
  quote: string;
}

export interface StyleContract {
  nativeSamples?: NativeSample[];
  contract: string;
  rules: Array<{ id: string; condition: string; change: string; why: string }>;
  voiceSamples: string[];
  conversionLocks?: string[];
}

export interface HotResourceEntry {
  name: string;
  value: string;
  rule?: string;
}

/** 单一动态热态账（<= 60 行精炼红线）：跨会话共享的"上一秒现场"与核心数值活状态。 */
export interface BibleHotState extends FactScope {
  asOfChapter: number;
  storyClock: string;
  timeJumpWarning?: string;
  freezeFrame: string;
  presentCast: string[];
  awayCast: string[];
  resourceLedger: HotResourceEntry[];
  recentHookCadence: string[];
  updatedAt?: string;
}

export interface MemoryRollup extends FactScope {
  id: string;
  scope: "act" | "volume";
  volume: number;
  actId?: string;
  title: string;
  startChapter: number;
  endChapter: number;
  summary: string;
  keyTurns: string[];
  openThreads: string[];
  provenance: Provenance;
}

export type BibleOp =
  | { type: "entity.upsert"; entity: Entity }
  | { type: "state.add"; entry: StateEntry }
  | { type: "thread.upsert"; thread: Thread }
  | { type: "knowledge.set"; row: KnowledgeRow }
  | { type: "chapter.record"; record: ChapterRecord }
  | { type: "rollup.upsert"; rollup: MemoryRollup }
  | { type: "hot_state.set"; hotState: BibleHotState }
  | { type: "style.voice_sample"; sample: string; source?: SampleSource };

export type SettlementKind = "resolve_short_term" | "settle_long_term" | "update_profile";

export interface PendingItem {
  id: string;
  op: BibleOp;
  evidence?: Evidence;
  located: boolean;
  run?: string;
  conflictsWith?: string;
  settlement?: SettlementKind;
}

export interface Bible {
  entities: Entity[];
  states: StateEntry[];
  threads: Thread[];
  knowledge: KnowledgeRow[];
  chapters: ChapterRecord[];
  rollups?: MemoryRollup[];
  hotState?: BibleHotState;
  style: StyleContract;
  pending: PendingItem[];
}

export interface BibleView {
  position: number;
  entities: Entity[];
  states: StateEntry[];
  threads: Thread[];
  knowledge: KnowledgeRow[];
  rollups?: MemoryRollup[];
}

export interface EntityHit {
  entity: Entity;
  count: number;
  firstIndex: number;
  matchedTerm: string;
  related?: boolean;
  relationReason?: string;
}

export interface AuditFinding {
  kind: "forgotten_thread" | "due_unpaid" | "knowledge_leak" | "state_conflict";
  severity: "warn" | "bad";
  title: string;
  detail: string;
  refId: string;
}
