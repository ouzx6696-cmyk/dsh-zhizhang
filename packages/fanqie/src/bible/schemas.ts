import { arr, bool, int, lit, obj, opt, record, str, type Parser } from "@zhizhang/core/schema";
import type {
  BibleHotState,
  BibleOp,
  ChapterRecord,
  Entity,
  Evidence,
  KnowledgeRow,
  MemoryRollup,
  PendingItem,
  Provenance,
  StateEntry,
  StyleContract,
  Thread,
} from "./types.js";

const ProvenanceSchema: Parser<Provenance> = obj(
  {
    source: lit("plan", "ledger", "author"),
    run: opt(str()),
    chapter: opt(int()),
    at: str(),
  },
  { strict: false },
);

const basis = opt(lit("witnessed", "reported", "inferred"));
const revision = str({ min: 1, max: 256, trim: true });
const factScope = {
  basis,
  sourceRevision: opt(revision),
  validFrom: opt(int({ min: 1 })),
  validUntil: opt(int({ min: 1 })),
  confirmation: opt(lit("pending", "confirmed", "invalidated")),
};
const sampleSource = {
  chapter: int({ min: 1 }),
  revision,
  context: str({ min: 1, max: 500, trim: true }),
};
const sample = str({ min: 10, max: 1200, trim: true });
const EvidenceSchema: Parser<Evidence> = obj(
  {
    basis,
    revision: opt(revision),
    chapter: int(),
    quote: str(),
    located: bool,
  },
  { strict: false },
);

const EntitySchema: Parser<Entity> = obj(
  {
    ...factScope,
    role: opt(lit("core", "regular", "exited")),
    hiddenCard: opt(str({ max: 2000 })),
    revealAt: opt(int({ min: 1 })),
    id: str({ min: 1 }),
    kind: lit("character", "item", "place", "faction", "rule", "term"),
    name: str(),
    aliases: arr(str()),
    matchCase: opt(bool),
    summary: str(),
    voiceAnchor: opt(str()),
    locked: arr(str()),
    global: opt(bool),
    related: opt(arr(str())),
    provenance: ProvenanceSchema,
  },
  { strict: false },
);

const StateEntrySchema: Parser<StateEntry> = obj(
  {
    ...factScope,
    id: str({ min: 1 }),
    entity: str(),
    field: str(),
    value: str(),
    since: int(),
    until: opt(int()),
    mode: lit("replace", "add"),
    status: lit("planned", "confirmed"),
    evidence: opt(EvidenceSchema),
    provenance: ProvenanceSchema,
  },
  { strict: false },
);

const ThreadSchema: Parser<Thread> = obj(
  {
    ...factScope,
    id: str({ min: 1 }),
    title: str(),
    kind: lit("foreshadow", "mystery", "promise", "debt"),
    opened: int(),
    plannedPayoff: opt(int()),
    closedAt: opt(int()),
    beats: arr(
      obj(
        {
          chapter: int(),
          kind: lit("plant", "push", "pay"),
          note: str(),
          evidence: opt(EvidenceSchema),
        },
        { strict: false },
      ),
    ),
    status: lit("open", "paid", "dropped"),
  },
  { strict: false },
);

const KnowledgeRowSchema: Parser<KnowledgeRow> = obj(
  {
    ...factScope,
    id: str({ min: 1 }),
    fact: str(),
    holder: str(),
    level: lit("不知", "怀疑", "误认", "知情", "公开"),
    since: int(),
    readerSeen: opt(bool),
    provableEvidence: opt(str({ max: 400 })),
    evidence: opt(EvidenceSchema),
  },
  { strict: false },
);

const ChapterRecordSchema: Parser<ChapterRecord> = obj(
  {
    ...factScope,
    chapter: str(),
    position: int(),
    revision: str(),
    summary: str(),
    handoff: obj(
      {
        ending: str(),
        openQuestions: arr(str()),
        positions: record(str()),
        carried: arr(str()),
      },
      { strict: false },
    ),
    hook: str(),
    emotion: str(),
  },
  { strict: false },
);

export const StyleContractSchema: Parser<StyleContract> = obj(
  {
    contract: str(),
    rules: arr(
      obj(
        {
          id: str(),
          condition: str(),
          change: str(),
          why: str(),
        },
        { strict: false },
      ),
    ),
    voiceSamples: arr(str()),
    nativeSamples: opt(arr(obj({ ...sampleSource, quote: sample }), { max: 4 })),
    conversionLocks: opt(arr(str())),
  },
  { strict: false },
);

export const BibleHotStateSchema: Parser<BibleHotState> = obj(
  {
    ...factScope,
    asOfChapter: int({ min: 0 }),
    storyClock: str(),
    timeJumpWarning: opt(str()),
    freezeFrame: str(),
    presentCast: arr(str()),
    awayCast: arr(str()),
    resourceLedger: arr(
      obj({ name: str({ min: 1 }), value: str(), rule: opt(str()) }, { strict: false }),
    ),
    recentHookCadence: arr(str()),
    updatedAt: opt(str()),
  },
  { strict: false },
);

export const MemoryRollupSchema: Parser<MemoryRollup> = obj(
  {
    ...factScope,
    id: str({ min: 1 }),
    scope: lit("act", "volume"),
    volume: int({ min: 1 }),
    actId: opt(str()),
    title: str({ min: 1 }),
    startChapter: int({ min: 1 }),
    endChapter: int({ min: 1 }),
    summary: str(),
    keyTurns: arr(str()),
    openThreads: arr(str()),
    provenance: ProvenanceSchema,
  },
  { strict: false },
);

export const EntitiesFileSchema = arr(EntitySchema);
export const StatesFileSchema = arr(StateEntrySchema);
export const ThreadsFileSchema = arr(ThreadSchema);
export const KnowledgeFileSchema = arr(KnowledgeRowSchema);
export const ChaptersFileSchema = arr(ChapterRecordSchema);
export const RollupsFileSchema = arr(MemoryRollupSchema);

const BIBLE_OP_TYPE_LIST = [
  "entity.upsert",
  "state.add",
  "thread.upsert",
  "knowledge.set",
  "chapter.record",
  "rollup.upsert",
  "hot_state.set",
  "style.voice_sample",
] as const satisfies readonly BibleOp["type"][];

/** 单一真源：全部合法 BibleOp 类型集合，供渲染层提案确认器与工作台契约共用。 */
export const BIBLE_OP_TYPES: ReadonlySet<string> = new Set(BIBLE_OP_TYPE_LIST);

export const BibleOpSchema: Parser<BibleOp> = (value, at = "$") => {
  const head = obj(
    {
      type: lit(...BIBLE_OP_TYPE_LIST),
    },
    { strict: false },
  )(value, at);
  if (head.type === "entity.upsert") {
    return obj({ type: lit("entity.upsert"), entity: EntitySchema }, { strict: false })(value, at);
  }
  if (head.type === "state.add") {
    return obj({ type: lit("state.add"), entry: StateEntrySchema }, { strict: false })(value, at);
  }
  if (head.type === "thread.upsert") {
    return obj({ type: lit("thread.upsert"), thread: ThreadSchema }, { strict: false })(value, at);
  }
  if (head.type === "knowledge.set") {
    return obj({ type: lit("knowledge.set"), row: KnowledgeRowSchema }, { strict: false })(
      value,
      at,
    );
  }
  if (head.type === "rollup.upsert") {
    return obj({ type: lit("rollup.upsert"), rollup: MemoryRollupSchema }, { strict: false })(
      value,
      at,
    );
  }
  if (head.type === "hot_state.set") {
    return obj({ type: lit("hot_state.set"), hotState: BibleHotStateSchema }, { strict: false })(
      value,
      at,
    );
  }
  if (head.type === "style.voice_sample") {
    return obj({ type: lit("style.voice_sample"), sample, source: opt(obj(sampleSource)) })(
      value,
      at,
    );
  }
  return obj({ type: lit("chapter.record"), record: ChapterRecordSchema }, { strict: false })(
    value,
    at,
  );
};

const SettlementKindSchema = lit("resolve_short_term", "settle_long_term", "update_profile");

export const PendingFileSchema: Parser<PendingItem[]> = arr(
  obj(
    {
      id: str({ min: 1 }),
      op: BibleOpSchema,
      evidence: opt(EvidenceSchema),
      located: bool,
      run: opt(str()),
      conflictsWith: opt(str()),
      settlement: opt(SettlementKindSchema),
    },
    { strict: false },
  ),
);
