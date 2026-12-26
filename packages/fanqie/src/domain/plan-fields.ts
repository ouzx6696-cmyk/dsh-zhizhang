/**
 * 浏览器安全（零 node:* 依赖）的卷/幕/章纲统一字段 Schema：
 * 供 packages/fanqie/src/domain/plan-schemas.ts 与 apps/desktop/src/shared/contract 共同复用，
 * 彻底消除“领域新增字段、契约白名单静默剥离”的双写漂移。
 */
import { arr, bool, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";

/** 章纲自然戏剧呼吸意图：取代全书单一字数盒，允许短切悬停与重场爆发自然伸缩。 */
export const RHYTHM_INTENTS = ["short_cliff", "steady", "buildup", "climax"] as const;
export type ChapterRhythmIntent = (typeof RHYTHM_INTENTS)[number];

export const RHYTHM_INTENT_LABELS: Record<ChapterRhythmIntent, string> = {
  short_cliff: "短切悬停",
  steady: "常规推进",
  buildup: "闲笔蓄势",
  climax: "重场爆发",
};

const actStatusField = opt(lit("planned", "writing", "completed"));
const rhythmIntentField = opt(lit(...RHYTHM_INTENTS));

const namedTargets = opt(arr(str({ trim: true, min: 1, max: 120 }), { max: 30 }));
const direction = opt(str({ max: 1000 }));
const planDirections = {
  continuity: direction,
  pov: direction,
  revealLimit: direction,
  prerequisites: opt(arr(str({ trim: true, min: 1, max: 500 }), { max: 20 })),
  characters: namedTargets,
  rules: namedTargets,
  closing: direction,
  volumeEnd: opt(bool),
};
export const PlanDirectionsSchema = obj(planDirections, { strict: false });
export type PlanDirections = Infer<typeof PlanDirectionsSchema>;

function createActSchema(bounded: boolean) {
  const s = (max: number) => (bounded ? str({ min: 1, max }) : str({ min: 1 }));
  const o = (max: number) => (bounded ? opt(str({ max })) : opt(str()));
  return obj(
    {
      id: opt(str({ min: 1, max: 60 })),
      title: s(200),
      startChapter: opt(int({ min: 1 })),
      endChapter: opt(int({ min: 1 })),
      goal: s(2000),
      escalation: o(2000),
      climax: o(2000),
      hookTrigger: o(2000),
      antagonistAgenda: o(2000),
      focalMinorCast: o(2000),
      stateLockIn: o(2000),
      stateLockOut: o(2000),
      acceptedAt: o(120),
      status: actStatusField,
      ...planDirections,
    },
    { strict: bounded },
  );
}

function createVolumeSchema(bounded: boolean, actSchema: ReturnType<typeof createActSchema>) {
  const s = (max: number) => (bounded ? str({ min: 1, max }) : str({ min: 1 }));
  const o = (max: number) => (bounded ? opt(str({ max })) : opt(str()));
  return obj(
    {
      volume: int({ min: 1 }),
      title: s(200),
      summary: s(4000),
      startChapter: int({ min: 1 }),
      endChapter: int({ min: 1 }),
      entryCondition: o(1000),
      exitGoal: o(1000),
      ...planDirections,
      acts: opt(arr(actSchema, { max: 20 })),
    },
    { strict: bounded },
  );
}

function createOutlineSchema(bounded: boolean) {
  const s = (max: number) => (bounded ? str({ min: 1, max }) : str({ min: 1 }));
  return obj(
    {
      position: int({ min: 1 }),
      volume: opt(int({ min: 1 })),
      actId: opt(str({ min: 1, max: 60 })),
      title: s(200),
      synopsis: s(4000),
      conflict: s(2000),
      hook: s(2000),
      rhythmIntent: rhythmIntentField,
      promiseChoice: opt(str({ max: 500 })),
      promiseConsequence: opt(str({ max: 500 })),
      deferUntil: opt(int({ min: 1 })),
      deferReason: opt(str({ max: 300 })),
      emotionBeat: opt(str({ max: 120 })),
      ...planDirections,
      involvedEntities: opt(arr(str({ min: 1, max: 60 }), { max: 20 })),
      payoffThreads: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
    },
    { strict: bounded },
  );
}

/** 磁盘落盘解析（允许历史长文本无损读取）。 */
export const BookActSchema = createActSchema(false);
export const BookVolumeSchema = createVolumeSchema(false, BookActSchema);
export const ChapterOutlineSchema = createOutlineSchema(false);

/** IPC / 工作台命令输入校验（同源字段定义，带长度上界保护）。 */
const BookActInputSchema = createActSchema(true);
export const BookVolumeInputSchema = createVolumeSchema(true, BookActInputSchema);
export const ChapterOutlineInputSchema = createOutlineSchema(true);
