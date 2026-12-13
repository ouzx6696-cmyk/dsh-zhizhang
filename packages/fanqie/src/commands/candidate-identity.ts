import { AppError, isAppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  readTextIfExists,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { chapterPositionFromId, countChineseWords } from "../domain/chapter.js";
import { parsePlainDraft } from "../domain/draft-rules.js";
import type { DerivedFrom } from "../domain/draft-schemas.js";
import { listChapters, readChapter } from "./chapter.js";

export interface CandidateKey {
  chapterId: string;
  candidateId: string;
}

/** Keep the reviewed bytes together: hashing only the body misses title, lineage and review changes. */
export async function candidateSnapshot(work: string, { chapterId, candidateId }: CandidateKey) {
  const read = async (suffix: string) =>
    readTextIfExists(
      await resolveResourcePathAsync(work, "candidates", chapterId, candidateId + suffix),
    );
  const [raw, meta] = await Promise.all([read(".md"), read(".meta.json")]);
  if (raw === undefined)
    throw new AppError("input.not_found", "未找到候选稿：" + chapterId + "/" + candidateId, {
      chapterId,
      candidateId,
    });
  const parsed = parsePlainDraft(raw.trim() + "\n<<<END>>>");
  const revision = "cand-v6-" + sha256(JSON.stringify([chapterId, candidateId, raw, meta ?? null]));
  return {
    meta,
    candidate: {
      id: candidateId,
      chapterId,
      ...parsed,
      revision,
      wordCount: countChineseWords(parsed.body),
    },
  };
}

export async function assertUndecided(work: string, { chapterId, candidateId }: CandidateKey) {
  for (const suffix of [".accepted.json", ".rejected.json"]) {
    const marker = await resolveResourcePathAsync(
      work,
      "candidates",
      chapterId,
      candidateId + suffix,
    );
    if ((await readTextIfExists(marker)) !== undefined)
      throw new AppError("storage.conflict", "该候选已处置，请刷新候选列表。");
  }
}

export async function pendingSnapshot(
  work: string,
  key: CandidateKey & { expectedCandidateRevision: string },
) {
  await assertUndecided(work, key);
  const snap = await candidateSnapshot(work, key);
  assertRevisionMatch(
    key.expectedCandidateRevision,
    snap.candidate.revision,
    "候选内容或审读信息已变更，请重新对照。",
    { requireExpected: true },
  );
  return snap;
}

/** A trial can follow a pending route. Only a promoted, unchanged source can enter a manuscript. */
export async function checkPredecessor(
  work: string,
  chapterId: string,
  source: DerivedFrom | undefined,
  stage: "stage" | "adopt",
) {
  const position = chapterPositionFromId(chapterId);
  if (!source) {
    if (stage === "adopt" && position > 1)
      throw new AppError("storage.conflict", "未记录紧邻上章的依据，请重新装包并暂存后再采纳。");
    return;
  }
  if (
    !source.sourceHash ||
    position < 1 ||
    chapterPositionFromId(source.chapterId) !== position - 1 ||
    (source.kind === "candidate") !== Boolean(source.candidateId)
  )
    throw new AppError("storage.conflict", "上章来源不完整或与章序不符，请重新装包。");
  if (source.kind === "candidate" && source.candidateId) {
    if (stage === "adopt")
      throw new AppError(
        "storage.conflict",
        "试读路线尚未转为有效上章，请先采纳对应版本或重新起稿。",
      );
    const key = { chapterId: source.chapterId, candidateId: source.candidateId };
    await assertUndecided(work, key);
    const { candidate } = await candidateSnapshot(work, key);
    if (
      sha256(candidate.body) !== source.sourceHash ||
      (source.sourceRevision && source.sourceRevision !== candidate.revision)
    )
      throw new AppError("storage.conflict", "上章候选已变化，请重新装包。");
    return;
  }
  // Refuse aliases and gaps, not merely a filename apparently containing the right number.
  const matches = (await listChapters(work)).filter((r) => r.position === position - 1);
  if (matches.length !== 1 || matches[0].id !== source.chapterId)
    throw new AppError("storage.conflict", "上章缺失或存在同号章，请先核对版本。");
  const doc = await readChapter(work, source.chapterId).catch((err) => {
    if (isAppError(err, "input.not_found"))
      throw new AppError("storage.conflict", "上章文件已变化，请重新装包。");
    throw err;
  });
  // 正式前章以正文内容哈希为准：仅对上章做审读通过或定稿（正文未变）不应误废下章已暂存候选。
  if (
    doc.meta.id !== source.chapterId ||
    !doc.body.trim() ||
    sha256(doc.body) !== source.sourceHash
  )
    throw new AppError("storage.conflict", "上章正文已变化，请重新核对接续处并装包。");
}
