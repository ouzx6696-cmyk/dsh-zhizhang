import type { ContextPacket } from "@zhizhang/core/agent";
import type { LockService } from "@zhizhang/core/lock";
import type { DerivedFrom, WritingBrief } from "../domain/draft-schemas.js";
import type { BookPace } from "../domain/pace.js";
import type { ResolvedChapterPlan } from "../domain/plan.js";
import type { BookPlanContext, ContextDiagnostics } from "./builder.js";
import type { readWorkPlan } from "../commands/plan.js";
import type { ContextProof } from "./proof.js";
import type { SourceGroup } from "./sources.js";

export interface ContextOptions {
  sessionId?: string;
  contextTokens?: number;
  libraryRoot?: string;
  lock?: LockService;
  readonly?: boolean;
}

export interface ChapterContextRequest {
  branchId?: string;
  chapterId: string;
  position?: number;
  purpose?: "draft" | "review" | "revise" | "plan";
  grade?: "economy" | "standard" | "premium";
  note?: string;
  brief?: Partial<WritingBrief>;
  targetWords?: number;
  budgetTokens?: number;
  maxActHan?: number;
  noProse?: boolean;
  continueFromExisting?: boolean;
  previousCandidateId?: string;
  previousChapterId?: string;
}

export interface ContextSummary {
  boundary: number;
  opening: boolean;
  continuation: boolean;
  sources: SourceGroup[];
  exclusions: string[];
}

export interface PreparedChapter extends ContextSummary {
  contextProof?: ContextProof;
  targetHash: string | null;
  planRevision: string;
  packet: ContextPacket;
  diagnostics: ContextDiagnostics;
  resolvedPlan: ResolvedChapterPlan;
  targetWords: number;
  position: number;
  outlineText: string;
  grade: "economy" | "standard" | "premium";
  pace: BookPace;
  appliedCardIds: string[];
  existingPrefix?: string;
  existingTitle?: string;
  derivedFrom?: DerivedFrom;
}

export interface ContextPreviewResult extends ContextSummary {
  chapterId: string;
  position: number;
  title: string;
  targetWords: number;
  grade: "economy" | "standard" | "premium";
  pace: BookPace;
  outlineSource: ResolvedChapterPlan["outlineSource"];
  volumeTitle?: string;
  actTitle?: string;
  actProgress?: string;
  nextChapterTitle?: string;
  diagnostics: ContextDiagnostics;
}

export function buildBookPlanContext(
  workTitle: string | undefined,
  plan: Awaited<ReturnType<typeof readWorkPlan>>,
  resolved: ResolvedChapterPlan,
  pace: BookPace | undefined,
): BookPlanContext {
  const { volume: vol, act, nextChapter: next, actProgress } = resolved;
  const actSummary = act
    ? [act.goal, act.escalation ? `升级：${act.escalation}` : ""].filter(Boolean).join("；")
    : "";
  return {
    title: workTitle ?? plan.card?.title,
    genre: plan.card?.genre,
    pace,
    coreConflict: plan.foundation?.coreConflict,
    currentVolume: vol && {
      volume: vol.volume,
      title: vol.title,
      summary: vol.summary ?? "",
      ...(vol.entryCondition ? { entryCondition: vol.entryCondition } : {}),
      ...(vol.exitGoal ? { exitGoal: vol.exitGoal } : {}),
    },
    currentAct: act && {
      id: act.id,
      title: act.title,
      summary: actSummary,
      startChapter: act.startChapter,
      endChapter: act.endChapter,
      ...(act.climax ? { climax: act.climax } : {}),
      ...(act.hookTrigger ? { hookTrigger: act.hookTrigger } : {}),
      ...(act.antagonistAgenda ? { antagonistAgenda: act.antagonistAgenda } : {}),
      ...(act.focalMinorCast ? { focalMinorCast: act.focalMinorCast } : {}),
      ...(act.stateLockIn ? { stateLockIn: act.stateLockIn } : {}),
      ...(act.stateLockOut ? { stateLockOut: act.stateLockOut } : {}),
      ...(actProgress ? { progressText: `第 ${actProgress.index}/${actProgress.total} 章` } : {}),
    },
    nextChapter: next && {
      chapter: next.position,
      title: next.title,
      goal: next.synopsis,
      conflict: next.conflict,
      hook: next.hook,
    },
  };
}
