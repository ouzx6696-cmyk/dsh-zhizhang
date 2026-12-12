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
import { upsertChapterIndexEntry } from "@zhizhang/core/index-db";
import { commitIntent } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { bool, int, lit, obj, opt, str } from "@zhizhang/core/schema";
import {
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
import { saveChapterHistorySnapshot } from "./chapter-history.js";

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
    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      const candId = file.slice(0, -3);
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

export async function readCandidate(
  workPath: string,
  chapterId: string,
  candidateId: string,
): Promise<{ id: string; chapterId: string; title: string; body: string; wordCount: number }> {
  const filePath = await resolveResourcePathAsync(
    workPath,
    "candidates",
    chapterId,
    `${candidateId}.md`,
  );
  const raw = await readTextIfExists(filePath);
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到候选稿：${chapterId}/${candidateId}`, {
      chapterId,
      candidateId,
    });
  }
  const parsed = parsePlainDraft(`${raw.trim()}\n<<<END>>>`);
  return {
    id: candidateId,
    chapterId,
    title: parsed.title,
    body: parsed.body,
    wordCount: countChineseWords(parsed.body),
  };
}

export async function acceptCandidate(
  workPath: string,
  input: {
    chapterId: string;
    candidateId: string;
    mode?: "replace" | "append";
    expectedRevision?: string;
  },
  lock: LockService = defaultLockService,
): Promise<AcceptCandidateResult> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const cand = await readCandidate(workPath, input.chapterId, input.candidateId);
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
    const reviewed = await readJson(
      await resolveResourcePathAsync(
        workPath,
        "candidates",
        input.chapterId,
        `${input.candidateId}.meta.json`,
      ),
      CandidateReview,
    );
    if (reviewed && reviewed.bodyHash !== sha256(cand.body)) {
      throw new AppError("storage.conflict", "候选稿已变更，请重新审读");
    }
    const isFormalReview = Boolean(
      reviewed &&
      reviewed.review &&
      input.mode !== "append" &&
      reviewed.reviewPerformed !== false &&
      reviewed.mode !== "deai" &&
      reviewed.mode !== "polish",
    );
    const review = isFormalReview ? reviewed : undefined;

    if (prev && prev.body.trim().length > 0) {
      await saveChapterHistorySnapshot(workPath, input.chapterId, prev, systemClock);
    }

    const nextBody =
      input.mode === "append" && prev?.body ? `${prev.body.trimEnd()}\n\n${cand.body}` : cand.body;
    const nextStatus: ChapterStatus = review ? "reviewed" : "drafted";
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

    doc.meta.revision = chapterRevision(doc);
    const acceptedPath = await resolveResourcePathAsync(
      workPath,
      "candidates",
      input.chapterId,
      `${input.candidateId}.accepted.json`,
    );
    const prevAcceptedRaw = await readTextIfExists(acceptedPath);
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
            beforeHash: prevAcceptedRaw === undefined ? null : sha256(prevAcceptedRaw),
            after: JSON.stringify(
              { acceptedAt: systemClock.iso(), revision: doc.meta.revision },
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
    const rejectedPath = await resolveResourcePathAsync(
      workPath,
      "candidates",
      input.chapterId,
      `${input.candidateId}.rejected.json`,
    );
    await fs.rm(rejectedPath, { force: true });
    const staleDownstreamCandidates = await reconcileDownstreamCandidates(
      workPath,
      input.chapterId,
      input.candidateId,
      nextStatus,
      nextBodyHash,
    );
    return { ...doc, staleDownstreamCandidates };
  });
}

export async function rejectCandidate(
  workPath: string,
  input: { chapterId: string; candidateId: string; reason?: string },
  lock: LockService = defaultLockService,
): Promise<{ candidateId: string; rejectedAt: string }> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    await readCandidate(workPath, input.chapterId, input.candidateId);
    const rejectedAt = systemClock.iso();
    await atomicWrite(
      await resolveResourcePathAsync(
        workPath,
        "candidates",
        input.chapterId,
        `${input.candidateId}.rejected.json`,
      ),
      JSON.stringify({ rejectedAt, reason: input.reason ?? "" }, null, 2),
    );
    await fs.rm(
      await resolveResourcePathAsync(
        workPath,
        "candidates",
        input.chapterId,
        `${input.candidateId}.accepted.json`,
      ),
      { force: true },
    );
    return { candidateId: input.candidateId, rejectedAt };
  });
}
