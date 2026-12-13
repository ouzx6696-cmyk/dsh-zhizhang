import { arr, bool, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import type { ChapterInspectMetrics, DualTrackDiagnostic, RhythmMetrics } from "./inspect.js";

export const WritingBriefSchema = obj({
  goal: opt(str({ max: 600 })),
  agreedBeats: opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
  mustKeepQuotes: opt(arr(str({ min: 1, max: 400 }), { max: 10 })),
  avoidPatterns: opt(arr(str({ min: 1, max: 200 }), { max: 10 })),
  boundCardIds: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
});

export type WritingBrief = Infer<typeof WritingBriefSchema>;

export const DerivedFromSchema = obj(
  {
    kind: lit("final", "reviewed", "drafted", "candidate"),
    chapterId: str({ min: 1 }),
    candidateId: opt(str({ min: 1 })),
    sourceHash: opt(str({ min: 1 })),
    sourceRevision: opt(str({ min: 1 })),
  },
  { strict: false },
);

export interface DerivedFrom {
  kind: "final" | "reviewed" | "drafted" | "candidate";
  chapterId: string;
  candidateId?: string;
  sourceHash?: string;
  sourceRevision?: string;
}

export interface DraftOutput {
  title: string;
  body: string;
}

export interface ReviewIssue {
  kind: "continuity" | "reader";
  quote: string;
  issue: string;
  fix: string;
  omission?: boolean;
}

export interface ReviewResult {
  verdict: "pass" | "revise" | "reject";
  issues: ReviewIssue[];
  summary: string;
}

export interface GateReport {
  passed: boolean;
  hygienePassed?: boolean;
  wordCount: number;
  reasons: string[];
  hits: string[];
  metrics?: ChapterInspectMetrics;
  rhythm?: RhythmMetrics;
  track1?: DualTrackDiagnostic[];
  track2?: DualTrackDiagnostic[];
  hints?: string[];
}

export const ReviewIssueSchema = obj({
  kind: lit("continuity", "reader"),
  quote: str(),
  issue: str({ min: 1 }),
  fix: str({ min: 1 }),
  omission: opt(bool),
});

export const ReviewResultSchema = obj({
  verdict: lit("pass", "revise", "reject"),
  issues: arr(ReviewIssueSchema, { max: 50 }),
  summary: str({ min: 1 }),
});

export const DraftJsonSchema = obj({
  title: str({ min: 1 }),
  body: str({ min: 1 }),
});
