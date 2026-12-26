import { systemClock } from "@zhizhang/core/clock";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError, isAppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  isEnoent,
  resolveResourcePathAsync,
  readJson,
  readTextIfExists,
  sha256,
} from "@zhizhang/core/fs";
import { upsertChapterIndexEntry } from "../storage/chapter-index.js";
import { commitIntent } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { bool, int, lit, obj, opt, str, parseJson } from "@zhizhang/core/schema";
import {
  chapterPositionFromId,
  countChineseWords,
  serializeChapterMarkdown,
  type ChapterDocument,
} from "../domain/chapter.js";
import type { ChapterStatus } from "../domain/status.js";
import { parsePlainDraft } from "../domain/draft-rules.js";
import {
  DerivedFromSchema,
  ReviewResultSchema,
  type DerivedFrom,
} from "../domain/draft-schemas.js";
import {
  DerivedFromMetaSchema,
  reconcileDownstreamCandidates,
  type StaleDownstreamCandidate,
} from "./candidate-lineage.js";
import { chapterDocToRow, chapterRevision, readChapter } from "./chapter.js";
import { candidateSnapshot, pendingSnapshot, checkPredecessor } from "./candidate-identity.js";
import { assertChapterPlanRevision } from "./plan-version.js";
import { saveChapterHistorySnapshot } from "./chapter-history.js";
import { assertChapterWritable } from "./chapter-protection.js";
import { readWorkMeta } from "../storage/work.js";
import { assertContextProof, ContextProofSchema } from "../context/proof.js";

export type { StaleDownstreamCandidate };

export interface CandidateView {
  id: string;
  chapterId: string;
  title: string;
  wordCount: number;
  accepted: boolean;
  rejected: boolean;
  derivedFrom?: DerivedFrom;
  routeGroup?: string;
  routeIndex?: number;
  routeLabel?: string;
  routeSummary?: string;
  isPrimary?: boolean;
}

export type AcceptCandidateResult = ChapterDocument & {
  staleDownstreamCandidates: StaleDownstreamCandidate[];
};

const CandidateReview = obj(
  {
    bodyHash: str(),
    contextProof: opt(ContextProofSchema),
    sourceConversationId: opt(str()),
    planRevision: opt(str({ min: 64, max: 64 })),
    title: opt(str()),
    editorPass: bool,
    editorRejections: int({ min: 0 }),
    review: opt(ReviewResultSchema),
    derivedFrom: opt(DerivedFromSchema),
    mode: opt(lit("revise", "deai", "polish")),
    reviewPerformed: opt(bool),
  },
  { strict: false },
);

export async function listCandidates(
  workPath: string,
  chapterId?: string,
  pendingOnly = false,
): Promise<CandidateView[]> {
  const root = path.join(workPath, "candidates");
  const chapterDirs: string[] = [];
  if (chapterId) {
    chapterDirs.push(chapterId);
  } else {
    try {
      const entries = await fs.readdir(root, { withFileTypes: true });
      for (const e of entries) {
        if (e.isDirectory()) chapterDirs.push(e.name);
      }
    } catch (err) {
      if (isEnoent(err)) return [];
      throw new AppError("storage.io", `无法读取候选目录：${root}`, { root });
    }
  }

  const out: CandidateView[] = [];
  for (const cid of chapterDirs) {
    const dir = await resolveResourcePathAsync(workPath, "candidates", cid);
    let files: string[];
    try {
      files = await fs.readdir(dir);
    } catch (err) {
      if (isEnoent(err)) continue;
      throw new AppError("storage.io", `无法读取章节候选目录：${dir}`, { dir });
    }
    // 目录快照只用于略过已经处置的条目；待审项仍读原件并复核标记。采纳、拒绝另走锁内版本校验。
    const names = pendingOnly ? new Set(files) : undefined;
    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      const candId = file.slice(0, -3);
      if (names?.has(candId + ".accepted.json") || names?.has(candId + ".rejected.json")) continue;
      const raw = await readTextIfExists(
        await resolveResourcePathAsync(workPath, "candidates", cid, file),
      );
      if (!raw) continue;
      const parsed = parsePlainDraft(`${raw.trim()}\n<<<END>>>`);
      const accepted =
        (await readTextIfExists(
          await resolveResourcePathAsync(workPath, "candidates", cid, `${candId}.accepted.json`),
        )) !== undefined;
      const rejected =
        (await readTextIfExists(
          await resolveResourcePathAsync(workPath, "candidates", cid, `${candId}.rejected.json`),
        )) !== undefined;
      if (pendingOnly && (accepted || rejected)) continue;
      const meta = await readJson(
        await resolveResourcePathAsync(workPath, "candidates", cid, `${candId}.meta.json`),
        DerivedFromMetaSchema,
      ).catch(() => undefined);
      const normalizedDerived = meta?.derivedFrom
        ? {
            kind: meta.derivedFrom.kind,
            chapterId: meta.derivedFrom.chapterId,
            ...(meta.derivedFrom.candidateId ? { candidateId: meta.derivedFrom.candidateId } : {}),
            ...(meta.derivedFrom.sourceHash ? { sourceHash: meta.derivedFrom.sourceHash } : {}),
            ...(meta.derivedFrom.sourceRevision
              ? { sourceRevision: meta.derivedFrom.sourceRevision }
              : {}),
          }
        : undefined;
      out.push({
        id: candId,
        chapterId: cid,
        title: parsed.title,
        wordCount: countChineseWords(parsed.body),
        accepted,
        rejected,
        ...(normalizedDerived ? { derivedFrom: normalizedDerived } : {}),
        ...(meta?.routeGroup ? { routeGroup: meta.routeGroup } : {}),
        ...(meta?.routeIndex !== undefined ? { routeIndex: meta.routeIndex } : {}),
        ...(meta?.routeLabel ? { routeLabel: meta.routeLabel } : {}),
        ...(meta?.routeSummary ? { routeSummary: meta.routeSummary } : {}),
        ...(meta?.isPrimary !== undefined ? { isPrimary: meta.isPrimary } : {}),
      });
    }
  }
  return out;
}

export async function readCandidate(workPath: string, chapterId: string, candidateId: string) {
  return (await candidateSnapshot(workPath, { chapterId, candidateId })).candidate;
}

export async function acceptCandidate(
  workPath: string,
  input: {
    chapterId: string;
    candidateId: string;
    mode?: "replace" | "append";
    expectedRevision: string;
    expectedCandidateRevision: string;
    mergedBody?: string;
  },
  lock: LockService = defaultLockService,
): Promise<AcceptCandidateResult> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const { candidate: cand, meta } = await pendingSnapshot(workPath, input);
    assertChapterWritable(await readWorkMeta(workPath), input.chapterId);
    const chapterPath = await resolveResourcePathAsync(
      workPath,
      "chapters",
      `${input.chapterId}.md`,
    );
    const prevRaw = await readTextIfExists(chapterPath);
    const prev = await readChapter(workPath, input.chapterId).catch((err) => {
      if (isAppError(err, "input.not_found")) return undefined;
      throw err;
    });
    assertRevisionMatch(
      input.expectedRevision,
      prev?.meta.revision ?? "",
      "正文已在别处修改，请刷新后再采纳",
      { allowEmptyExpected: true, requireExpected: true },
    );
    if (prev?.meta.status === "final")
      throw new AppError("gate.denied", "请先重开定稿章节再采纳候选");
    if (prev && prev.meta.id !== input.chapterId)
      throw new AppError("storage.conflict", "章号与文件名不一致，请核对原稿");
    const reviewed =
      meta === undefined ? undefined : parseJson(meta, CandidateReview, "candidate.review");
    if (reviewed?.planRevision) {
      const chPos = chapterPositionFromId(input.chapterId);
      await assertChapterPlanRevision(workPath, chPos, reviewed.planRevision);
    }
    await checkPredecessor(workPath, input.chapterId, reviewed?.derivedFrom, "adopt");
    const partial = input.mergedBody !== undefined;
    if (partial && (input.mode === "append" || !input.mergedBody?.trim()))
      throw new AppError("input.invalid", "部分采纳需提供非空的合并正文，且不能同时追加。");
    if (
      reviewed &&
      (reviewed.bodyHash !== sha256(cand.body) ||
        (reviewed.title !== undefined && reviewed.title !== cand.title))
    ) {
      throw new AppError("storage.conflict", "候选稿已变更，请重新审读");
    }
    const isFormalReview = Boolean(
      !partial &&
      reviewed &&
      reviewed.review &&
      input.mode !== "append" &&
      reviewed.reviewPerformed !== false &&
      reviewed.mode !== "deai" &&
      reviewed.mode !== "polish",
    );
    const review = isFormalReview ? reviewed : undefined;

    const nextBody =
      input.mergedBody ??
      (input.mode === "append" && prev?.body
        ? `${prev.body.trimEnd()}\n\n${cand.body}`
        : cand.body);
    const nextStatus: ChapterStatus = review ? "reviewed" : "drafted";
    if (reviewed?.contextProof) {
      if (reviewed.contextProof.requestId && reviewed.contextProof.requestId !== input.candidateId)
        throw new AppError("storage.conflict", "候选标识与连写凭证不一致");
      if (reviewed.sourceConversationId !== reviewed.contextProof.sessionId)
        throw new AppError("storage.conflict", "候选与上下文会话不一致，请重新装包");
      await assertContextProof(
        workPath,
        input.chapterId,
        reviewed.contextProof,
        "accept",
        nextBody,
      );
    }
    const nextBodyHash = sha256(nextBody);

    const doc: ChapterDocument = {
      meta: {
        id: input.chapterId,
        title:
          input.mode === "append"
            ? prev?.meta.title || cand.title || input.chapterId
            : cand.title || prev?.meta.title || input.chapterId,
        status: nextStatus,
        revision: "",
        outline: prev?.meta.outline,
        scenes: prev?.meta.scenes,
        editorPass: review?.editorPass ?? false,
        editorRejections: review?.editorRejections,
        review:
          review && review.review
            ? {
                round: review.editorRejections + 1,
                verdict: review.review.verdict,
                quotes: review.review.issues.map((issue) => issue.quote),
                at: systemClock.iso(),
              }
            : undefined,
      },
      body: nextBody,
    };

    if (prev && prev.body === doc.body && prev.meta.title === doc.meta.title)
      throw new AppError("gate.denied", "候选与当前正文及标题相同，无需采纳。");
    if (prev && prev.body.trim().length > 0)
      await saveChapterHistorySnapshot(workPath, input.chapterId, prev, systemClock);
    doc.meta.revision = chapterRevision(doc);
    const acceptedPath = await resolveResourcePathAsync(
      workPath,
      "candidates",
      input.chapterId,
      `${input.candidateId}.accepted.json`,
    );

    await pendingSnapshot(workPath, input);
    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `accept-candidate-${input.chapterId}-${input.candidateId}-${systemClock.now()}`,
        writes: [
          {
            path: chapterPath,
            beforeHash: prevRaw === undefined ? null : sha256(prevRaw),
            after: serializeChapterMarkdown(doc),
          },
          {
            path: acceptedPath,
            beforeHash: null,
            after: JSON.stringify(
              {
                acceptedAt: systemClock.iso(),
                revision: doc.meta.revision,
                candidateRevision: cand.revision,
                bodyHash: nextBodyHash,
                partial,
              },
              null,
              2,
            ),
          },
        ],
        meta: {
          operation: "fanqie.candidate.accept",
          chapterId: input.chapterId,
          candidateId: input.candidateId,
        },
      },
      lock,
      { kind: "work", path: workPath },
    );
    await upsertChapterIndexEntry(workPath, chapterPath, {
      ...chapterDocToRow(doc, input.chapterId),
      body: doc.body,
    });
    const staleDownstreamCandidates = await reconcileDownstreamCandidates(
      workPath,
      input.chapterId,
      input.candidateId,
      nextStatus,
      nextBodyHash,
      cand.revision,
      doc.meta.revision,
    );
    return { ...doc, staleDownstreamCandidates };
  });
}

export async function rejectCandidate(
  workPath: string,
  input: {
    chapterId: string;
    candidateId: string;
    reason?: string;
    expectedCandidateRevision: string;
  },
  lock: LockService = defaultLockService,
): Promise<{ candidateId: string; rejectedAt: string }> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    await pendingSnapshot(workPath, input);
    const rejectedAt = systemClock.iso();
    await atomicWrite(
      await resolveResourcePathAsync(
        workPath,
        "candidates",
        input.chapterId,
        `${input.candidateId}.rejected.json`,
      ),
      JSON.stringify(
        {
          rejectedAt,
          candidateRevision: input.expectedCandidateRevision,
          reason: input.reason ?? "",
        },
        null,
        2,
      ),
    );
    return { candidateId: input.candidateId, rejectedAt };
  });
}
