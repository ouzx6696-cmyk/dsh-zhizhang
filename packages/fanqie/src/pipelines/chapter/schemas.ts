import { arr, bool, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import type { ChapterInspectMetrics } from "../../domain/inspect.js";
import type { BookPace } from "../../domain/pace.js";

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
  },
  { strict: false },
);

export interface DerivedFrom {
  kind: "final" | "reviewed" | "drafted" | "candidate";
  chapterId: string;
  candidateId?: string;
  sourceHash?: string;
}

export const ChapterPipelineReq = obj({
  chapterId: str({ min: 1 }),
  position: opt(str()),
  grade: opt(lit("economy", "standard", "premium")),
  golden: opt(lit("true", "false")),
  note: opt(str()),
  brief: opt(WritingBriefSchema),
  targetWords: opt(int({ min: 500, max: 20000 })),
  continueFromExisting: opt(bool),
  previousCandidateId: opt(str({ min: 1 })),
});

export type ChapterReq = Infer<typeof ChapterPipelineReq>;

export interface DraftOutput {
  title: string;
  body: string;
}

export interface BeatsOutput {
  scenes: Array<{
    title: string;
    goal: string;
    conflict: string;
    hook?: string;
  }>;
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

export interface RouteSelectResult {
  bestIndex: number;
  summaries: string[];
  reason?: string;
}

export interface GateReport {
  passed: boolean;
  wordCount: number;
  reasons: string[];
  hits: string[];
  metrics?: ChapterInspectMetrics;
  hints?: string[];
}

export interface RouteCandidateRecord {
  title: string;
  body: string;
  gate: GateReport;
  routeIndex: number;
  routeLabel: string;
  routeSummary?: string;
  isPrimary: boolean;
}

export interface ChapterRunResult {
  title: string;
  body: string;
  beats: BeatsOutput;
  gate: GateReport;
  review: ReviewResult;
  editorPass: boolean;
  editorRejections: number;
  derivedFrom?: DerivedFrom;
  routeGroup?: string;
  routeIndex?: number;
  routeLabel?: string;
  routeSummary?: string;
  alternatives?: RouteCandidateRecord[];
}

export interface ChapterPipelineState extends Record<string, unknown> {
  outlineText?: string;
  grade?: "economy" | "standard" | "premium";
  pace?: BookPace;
  mechanicalHints?: string;
  beats?: BeatsOutput;
  passingDrafts?: Array<{
    draft: DraftOutput;
    routeIndex: number;
    routeLabel: string;
  }>;
  currentDraft?: DraftOutput;
  pendingIssues?: ReviewIssue[];
  appliedCardIds?: string[];
  derivedFrom?: DerivedFrom;
  targetWords?: number;
  existingPrefix?: string;
  existingTitle?: string;
  baselineWords?: number;
}

export const BeatsSchema = obj({
  scenes: arr(
    obj({
      title: str({ min: 1 }),
      goal: str({ min: 1 }),
      conflict: str({ min: 1 }),
      hook: opt(str()),
    }),
    { max: 20 },
  ),
});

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

export const RouteSelectResultSchema = obj(
  {
    bestIndex: int({ min: 0, max: 10 }),
    summaries: arr(str(), { max: 10 }),
    reason: opt(str()),
  },
  { strict: false },
);

export const DraftJsonSchema = obj({
  title: str({ min: 1 }),
  body: str({ min: 1 }),
});
