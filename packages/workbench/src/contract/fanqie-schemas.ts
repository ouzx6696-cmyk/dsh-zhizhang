import { AppError } from "@zhizhang/core/errors";
import { arr, int, lit, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import type { BibleOp, Provenance } from "@zhizhang/fanqie/bible";
import { WORK_SCALES } from "@zhizhang/fanqie/storage";

export const workGradeField = lit("economy", "standard", "premium");
export const workScaleField = lit(...WORK_SCALES);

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
export const bibleOpField: Parser<BibleOp> = (value, at = "$") => {
  const shape = obj({ type: lit(...BIBLE_OP_TYPES) }, { strict: false })(value, at);
  const key = BIBLE_OP_KEYS[shape.type];
  const payload: unknown =
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new AppError("input.invalid", `${at}.${key}: expected object`, { path: `${at}.${key}` });
  }
  return value as BibleOp;
};

export const provenanceField: Parser<Provenance> = obj({
  source: lit("plan", "ledger", "author"),
  run: opt(str()),
  chapter: opt(int({ min: 1 })),
  at: str({ min: 1 }),
});

export const decisionField: Parser<"accept" | "reject" | { edit: BibleOp }> = (value, at = "$") =>
  value === "accept" || value === "reject" ? value : obj({ edit: bibleOpField })(value, at);

const actInputField = obj(
  {
    id: opt(str({ min: 1, max: 60 })),
    title: str({ min: 1, max: 200 }),
    startChapter: opt(int({ min: 1 })),
    endChapter: opt(int({ min: 1 })),
    goal: str({ min: 1, max: 2000 }),
    escalation: opt(str({ max: 2000 })),
    climax: opt(str({ max: 2000 })),
    status: opt(lit("planned", "writing", "completed")),
  },
  { strict: false },
);

export const volumeInputField = obj(
  {
    volume: int({ min: 1 }),
    title: str({ min: 1, max: 200 }),
    summary: str({ min: 1, max: 4000 }),
    startChapter: int({ min: 1 }),
    endChapter: int({ min: 1 }),
    entryCondition: opt(str({ max: 1000 })),
    exitGoal: opt(str({ max: 1000 })),
    acts: opt(arr(actInputField, { max: 20 })),
  },
  { strict: false },
);

export const outlineInputField = obj(
  {
    position: int({ min: 1 }),
    volume: opt(int({ min: 1 })),
    actId: opt(str({ min: 1, max: 60 })),
    title: str({ min: 1, max: 200 }),
    synopsis: str({ min: 1, max: 4000 }),
    conflict: str({ min: 1, max: 2000 }),
    hook: str({ min: 1, max: 2000 }),
    emotionBeat: opt(str({ max: 120 })),
    involvedEntities: opt(arr(str({ min: 1, max: 60 }), { max: 20 })),
    payoffThreads: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
  },
  { strict: false },
);

export const writingBriefField = obj({
  goal: opt(str({ max: 600 })),
  agreedBeats: opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
  mustKeepQuotes: opt(arr(str({ min: 1, max: 400 }), { max: 10 })),
  avoidPatterns: opt(arr(str({ min: 1, max: 200 }), { max: 10 })),
  boundCardIds: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
});
