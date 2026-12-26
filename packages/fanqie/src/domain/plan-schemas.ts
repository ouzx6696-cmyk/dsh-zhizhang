import { formatTag } from "@zhizhang/core/paths";
import { arr, lit, obj, opt, str } from "@zhizhang/core/schema";
import { BOOK_PACES, type BookPace } from "./pace.js";
import type { WorkScale } from "../storage/work.js";
import type { PlanDirections } from "./plan-fields.js";

export {
  BookActSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
  RHYTHM_INTENTS,
  RHYTHM_INTENT_LABELS,
  type ChapterRhythmIntent,
} from "./plan-fields.js";
export type { BookPace, WorkScale };

export interface BookCardOutput {
  title: string;
  genre: string;
  hook: string;
  sellingPoints: string[];
  targetAudience: string;
  pace?: BookPace;
  readerPromise?: string;
}

export interface BookAntagonist {
  name: string;
  motivation: string;
  response?: string;
}

export interface BookFoundationOutput {
  protagonist: { name: string; goal: string; flaw: string; goldenFinger: string };
  worldview: string;
  powerSystem: string;
  coreConflict: string;
  locks?: string[];
  antagonist?: BookAntagonist;
}

export type ActStatus = "planned" | "writing" | "completed";

export interface BookAct extends PlanDirections {
  id?: string;
  title: string;
  startChapter?: number;
  endChapter?: number;
  goal: string;
  escalation?: string;
  climax?: string;
  /** 幕纲承重墙（可选）：入局诱因、对手私利算盘、大场面具名小人物落点、幕初/幕末双端状态锁与按幕验收戳。 */
  hookTrigger?: string;
  antagonistAgenda?: string;
  focalMinorCast?: string;
  stateLockIn?: string;
  stateLockOut?: string;
  acceptedAt?: string;
  status?: ActStatus;
}

export interface BookVolume extends PlanDirections {
  volume: number;
  title: string;
  summary: string;
  startChapter: number;
  endChapter: number;
  entryCondition?: string;
  exitGoal?: string;
  acts?: BookAct[];
}

export interface BookStructureOutput {
  volumes: BookVolume[];
}

export interface ChapterOutlineItem extends PlanDirections {
  position: number;
  title: string;
  synopsis: string;
  conflict: string;
  hook: string;
  volume?: number;
  actId?: string;
  rhythmIntent?: import("./plan-fields.js").ChapterRhythmIntent;
  emotionBeat?: string;
  involvedEntities?: string[];
  payoffThreads?: string[];
  promiseChoice?: string;
  promiseConsequence?: string;
  deferUntil?: number;
  deferReason?: string;
}

export interface BookOutlineOutput {
  chapters: ChapterOutlineItem[];
}

export interface BookPlanResult {
  card: BookCardOutput;
  foundation: BookFoundationOutput;
  structure: BookStructureOutput;
  outline: BookOutlineOutput;
  outlineCount: number;
}

export const BookCardSchema = obj({
  title: str({ min: 1 }),
  genre: str({ min: 1 }),
  hook: str({ min: 1 }),
  sellingPoints: arr(str({ min: 1 }), { max: 10 }),
  targetAudience: str({ min: 1 }),
  pace: opt(lit(...BOOK_PACES)),
  readerPromise: opt(str()),
});

export const BookCardFileSchema = obj(
  {
    format: formatTag,
    title: str({ min: 1 }),
    genre: str({ min: 1 }),
    hook: str({ min: 1 }),
    sellingPoints: arr(str({ min: 1 }), { max: 10 }),
    targetAudience: str({ min: 1 }),
    pace: opt(lit(...BOOK_PACES)),
    readerPromise: opt(str()),
  },
  { strict: false },
);

export const BookFoundationSchema = obj(
  {
    protagonist: obj({
      name: str({ min: 1 }),
      goal: str({ min: 1 }),
      flaw: str({ min: 1 }),
      goldenFinger: str({ min: 1 }),
    }),
    worldview: str({ min: 1 }),
    powerSystem: str({ min: 1 }),
    coreConflict: str({ min: 1 }),
    locks: opt(arr(str({ min: 1 }), { max: 20 })),
    antagonist: opt(
      obj({
        name: str({ min: 1 }),
        motivation: str({ min: 1 }),
        response: opt(str()),
      }),
    ),
  },
  { strict: false },
);
