import { AppError } from "@zhizhang/core/errors";
import { readJson, resolveResourcePathAsync, sha256 } from "@zhizhang/core/fs";
import { readCandidate } from "../commands/candidate.js";
import { assertUndecided } from "../commands/candidate-identity.js";
import { DerivedFromMetaSchema } from "../commands/candidate-lineage.js";
import { chapterPositionFromId } from "../domain/chapter.js";
import type { DerivedFrom } from "../domain/draft-schemas.js";

// 试读按候选元数据逐章回溯，在本幕内替换同号正式稿，不改写作品。
export async function loadTrialProse(work: string, source: DerivedFrom | undefined, first: number) {
  const rows = new Map<
    number,
    {
      id: string;
      candidateId: string;
      position: number;
      title: string;
      body: string;
      revision: string;
    }
  >();
  let cursor = source;
  while (cursor?.kind === "candidate" && cursor.candidateId) {
    const position = chapterPositionFromId(cursor.chapterId);
    if (position < first) break;
    await assertUndecided(work, { chapterId: cursor.chapterId, candidateId: cursor.candidateId });
    const doc = await readCandidate(work, cursor.chapterId, cursor.candidateId);
    if (
      (cursor.sourceHash && sha256(doc.body) !== cursor.sourceHash) ||
      (cursor.sourceRevision && cursor.sourceRevision !== doc.revision)
    )
      throw new AppError("storage.conflict", "试读依赖的候选已变更，请重新选择版本。");
    rows.set(position, {
      id: cursor.chapterId,
      candidateId: cursor.candidateId,
      position,
      title: doc.title,
      body: doc.body,
      revision: doc.revision,
    });
    const file = await resolveResourcePathAsync(
      work,
      "candidates",
      cursor.chapterId,
      `${cursor.candidateId}.meta.json`,
    );
    const meta = await readJson(file, DerivedFromMetaSchema);
    cursor = meta?.derivedFrom;
    if (
      cursor &&
      (chapterPositionFromId(cursor.chapterId) !== position - 1 ||
        (cursor.kind === "candidate" && (!cursor.candidateId || !cursor.sourceHash)))
    )
      throw new AppError("storage.conflict", "试读候选章序不连续，请核对来源。");
  }
  return rows;
}
