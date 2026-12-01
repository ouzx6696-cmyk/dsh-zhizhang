import { formatTag } from "@zhizhang/core/paths";
import { arr, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { BOOK_PACES, type BookPace } from "../../domain/pace.js";
import { WORK_SCALES, type WorkScale } from "../../storage/work.js";

export type { BookPace, WorkScale };

export const BookPipelineReq = obj({
  title: str({ min: 1 }),
  premise: str({ min: 1 }),
  genre: opt(str()),
  grade: opt(lit("economy", "standard", "premium")),
  scale: opt(lit(...WORK_SCALES)),
  outlineCount: opt(int({ min: 1, max: 100 })),
});

export type BookReq = Infer<typeof BookPipelineReq>;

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

export interface BookAct {
  id?: string;
  title: string;
  startChapter?: number;
  endChapter?: number;
  goal: string;
  escalation?: string;
  climax?: string;
  status?: ActStatus;
}

export interface BookVolume {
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

export interface ChapterOutlineItem {
  position: number;
  title: string;
  synopsis: string;
  conflict: string;
  hook: string;
  volume?: number;
  actId?: string;
  emotionBeat?: string;
  involvedEntities?: string[];
  payoffThreads?: string[];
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

export interface BookPipelineState extends Record<string, unknown> {
  scale?: WorkScale;
  card?: BookCardOutput;
  foundation?: BookFoundationOutput;
  structure?: BookStructureOutput;
  outline?: BookOutlineOutput;
  result?: BookPlanResult;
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

export interface BookConceptOutput {
  card: BookCardOutput;
  foundation: BookFoundationOutput;
}

export const BookConceptSchema = obj({
  card: BookCardSchema,
  foundation: BookFoundationSchema,
});

export const BookActSchema = obj(
  {
    id: opt(str({ min: 1, max: 60 })),
    title: str({ min: 1 }),
    startChapter: opt(int({ min: 1 })),
    endChapter: opt(int({ min: 1 })),
    goal: str({ min: 1 }),
    escalation: opt(str()),
    climax: opt(str()),
    status: opt(lit("planned", "writing", "completed")),
  },
  { strict: false },
);

export const BookVolumeSchema = obj(
  {
    volume: int({ min: 1 }),
    title: str({ min: 1 }),
    summary: str({ min: 1 }),
    startChapter: int({ min: 1 }),
    endChapter: int({ min: 1 }),
    entryCondition: opt(str()),
    exitGoal: opt(str()),
    acts: opt(arr(BookActSchema, { max: 20 })),
  },
  { strict: false },
);

export const BookStructureSchema = obj({
  volumes: arr(BookVolumeSchema, { max: 30 }),
});

export const ChapterOutlineSchema = obj(
  {
    position: int({ min: 1 }),
    title: str({ min: 1 }),
    synopsis: str({ min: 1 }),
    conflict: str({ min: 1 }),
    hook: str({ min: 1 }),
    volume: opt(int({ min: 1 })),
    actId: opt(str({ min: 1, max: 60 })),
    emotionBeat: opt(str({ max: 120 })),
    involvedEntities: opt(arr(str({ min: 1, max: 60 }), { max: 20 })),
    payoffThreads: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
  },
  { strict: false },
);

export const BookOutlineSchema = obj({
  chapters: arr(ChapterOutlineSchema, { max: 100 }),
});
