import { randomBytes } from "node:crypto";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { readTextIfExists, resolveResourcePath, sha256 } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { resolveWorkPace } from "../context/pace-resolve.js";
import { chapterPositionFromId } from "../domain/chapter.js";
import { DEFAULT_TARGET_WORDS, gateDraft } from "../domain/draft-rules.js";
import type { DerivedFrom, GateReport, ReviewResult } from "../domain/draft-schemas.js";
import { readWorkMeta } from "../storage/work.js";
import { assertUndecided, checkPredecessor } from "./candidate-identity.js";
import { assertChapterPlanRevision } from "./plan-version.js";
import { readWorkPlan } from "./plan.js";

export interface StageCandidateInput {
  chapterId: string;
  title: string;
  body: string;
  candidateId?: string;
  routeGroup?: string;
  routeIndex?: number;
  routeLabel?: string;
  routeSummary?: string;
  isPrimary?: boolean;
  review?: ReviewResult;
  derivedFrom?: DerivedFrom;
  expectedPlanRevision?: string;
  expectedTargetHash?: string | null;
  baselineWords?: number;
  sourceConversationId?: string;
}

export interface StagedCandidateResult {
  candidateId: string;
  chapterId: string;
  title: string;
  wordCount: number;
  gate: GateReport;
  filePath: string;
}

/**
 * 将 Agent 起草或修订的正文写入 candidates/<chapterId>/ 暂存区，
 * 自动运行纯 TS 机械质检与字数/禁区门禁，绝不静默覆盖正式章节正文。
 */
export async function stageCandidateDraft(
  workPath: string,
  input: StageCandidateInput,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
): Promise<StagedCandidateResult> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const chPos = chapterPositionFromId(input.chapterId);
    if (input.expectedPlanRevision !== undefined)
      await assertChapterPlanRevision(workPath, chPos, input.expectedPlanRevision);
    if (input.expectedTargetHash !== undefined) {
      const current = await readTextIfExists(
        resolveResourcePath(workPath, "chapters", input.chapterId + ".md"),
      );
      if ((current === undefined ? null : sha256(current)) !== input.expectedTargetHash)
        throw new AppError("storage.conflict", "目标章节已修改，请重新装配上下文");
    }
    const [workMeta, pace, plan] = await Promise.all([
      readWorkMeta(workPath).catch(() => undefined),
      resolveWorkPace(workPath),
      readWorkPlan(workPath).catch(() => undefined),
    ]);
    await checkPredecessor(workPath, input.chapterId, input.derivedFrom, "stage");
    const targetWords = workMeta?.settings.targetWords ?? DEFAULT_TARGET_WORDS;
    const rhythmIntent = plan?.outlines.find((o) => o.position === chPos)?.rhythmIntent;
    const cleanTitle = input.title.trim();
    let normalizedBody = input.body.replace(/\r\n?/g, "\n").trim();
    const firstHeading = /^#\s+([^\n]+)\n+([\s\S]*)$/.exec(normalizedBody);
    if (firstHeading && firstHeading[1].trim() === cleanTitle) {
      normalizedBody = firstHeading[2].trim();
    }
    const gate = gateDraft(
      { title: cleanTitle, body: normalizedBody },
      {
        targetWords,
        baselineWords: input.baselineWords,
        pace,
        genre: plan?.card?.genre,
        rhythmIntent,
      },
    );
    const candidateId = input.candidateId?.trim()
      ? input.candidateId.trim()
      : `cand-${clock.now().toString(36)}-${randomBytes(2).toString("hex")}`;
    await assertUndecided(workPath, { chapterId: input.chapterId, candidateId });
    const mdFile = resolveResourcePath(
      workPath,
      "candidates",
      input.chapterId,
      `${candidateId}.md`,
    );
    const metaFile = resolveResourcePath(
      workPath,
      "candidates",
      input.chapterId,
      `${candidateId}.meta.json`,
    );
    const bodyHash = sha256(normalizedBody);
    const metaJson = JSON.stringify(
      {
        runId: candidateId,
        planRevision: input.expectedPlanRevision,
        chapterId: input.chapterId,
        title: cleanTitle,
        wordCount: gate.wordCount,
        editorPass: input.review?.verdict === "pass",
        editorRejections: 0,
        bodyHash,
        gate,
        ...(input.review ? { review: input.review } : {}),
        ...(input.routeGroup ? { routeGroup: input.routeGroup } : {}),
        ...(input.routeIndex !== undefined ? { routeIndex: input.routeIndex } : {}),
        ...(input.routeLabel ? { routeLabel: input.routeLabel } : {}),
        ...(input.routeSummary ? { routeSummary: input.routeSummary } : {}),
        ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
        ...(input.derivedFrom ? { derivedFrom: input.derivedFrom } : {}),
        ...(input.sourceConversationId ? { sourceConversationId: input.sourceConversationId } : {}),
        createdAt: clock.iso(),
      },
      null,
      2,
    );
    const writes = await Promise.all([
      makeIntentWrite(mdFile, `# ${cleanTitle}\n\n${normalizedBody}\n`),
      makeIntentWrite(metaFile, metaJson),
    ]);
    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `stage-candidate-${input.chapterId}-${candidateId}-${clock.now()}`,
        writes,
        meta: { operation: "candidate.stage", chapterId: input.chapterId, candidateId },
      },
      lock,
      { kind: "work", path: workPath },
    );
    return {
      candidateId,
      chapterId: input.chapterId,
      title: cleanTitle,
      wordCount: gate.wordCount,
      gate,
      filePath: mdFile,
    };
  });
}
