import { AppError } from "@zhizhang/core/errors";
import { mapFiles, readTextIfExists, resolveResourcePathAsync, sha256 } from "@zhizhang/core/fs";
import { createBibleStore } from "../bible/store.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { chapterPlanRevision } from "../commands/plan-version.js";
import { readWorkPlan } from "../commands/plan.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../domain/chapter.js";
import type { DerivedFrom } from "../domain/draft-schemas.js";
import { readSerialContext } from "../serial/index.js";
import { readWorkMeta } from "../storage/work.js";
import { historicalRows, selectHistory } from "./boundary.js";
import type { ChapterContextRequest, ContextOptions } from "./prepare-types.js";
import { loadChapterReferenceCards } from "./prepare-refs.js";
import { loadTrialProse } from "./trial.js";
import { countHan } from "../domain/rules.js";
import type { ChapterRowView } from "../view/snapshot.js";

export async function chapterSnapshot(
  work: string,
  req: ChapterContextRequest,
  options: ContextOptions,
) {
  const idPos = chapterPositionFromId(req.chapterId);
  const position = req.position ?? idPos;
  if (!Number.isSafeInteger(position) || position < 1 || (idPos && position !== idPos))
    throw new AppError("input.invalid", "请提供与章节编号一致的有效章序。");
  const bibleStore = createBibleStore(options.lock);
  const revision = await chapterPlanRevision(work, position);
  const [workMeta, chapterRaw, storedBible, chapters, plan, referenceCards, serial] =
    await Promise.all([
      readWorkMeta(work),
      readTextIfExists(await resolveResourcePathAsync(work, "chapters", `${req.chapterId}.md`)),
      bibleStore.read(work),
      listChapters(work, options.readonly ? { readonly: true } : undefined),
      readWorkPlan(work),
      loadChapterReferenceCards(work, req.chapterId, options.libraryRoot, req.brief?.boundCardIds),
      readSerialContext(work, position, req.branchId),
    ]);
  const parsedChapter = chapterRaw ? parseChapterMarkdown(chapterRaw) : undefined;
  const existingPrefix = req.continueFromExisting ? parsedChapter?.body.trim() : undefined;
  if (req.continueFromExisting && !existingPrefix)
    throw new AppError("input.invalid", `当前章节尚无已写正文，无法断点续写：${req.chapterId}`);
  const previousRows = chapters.filter((row) => row.position === position - 1);
  const previous = previousRows.length === 1 ? previousRows[0] : undefined;
  const serialPrev = serial.previous;
  if (
    req.branchId &&
    (req.branchId !== serial.branchId ||
      !serial.revision ||
      (req.previousCandidateId && req.previousCandidateId !== serialPrev?.candidateId) ||
      (req.previousChapterId && req.previousChapterId !== serialPrev?.chapterId))
  )
    throw new AppError("storage.conflict", "连写分支或上章来源与当前进度不符。");
  const candidateId = serialPrev?.candidateId ?? req.previousCandidateId;
  const chapterId = serialPrev?.chapterId ?? req.previousChapterId ?? previous?.id;
  if (
    candidateId &&
    (!chapterId || position <= 1 || chapterPositionFromId(chapterId) !== position - 1)
  )
    throw new AppError(
      "input.invalid",
      "试读续接须指定紧邻上章的 previousChapterId 和 previousCandidateId。",
    );
  if (!candidateId && req.previousChapterId && req.previousChapterId !== previous?.id)
    throw new AppError("input.invalid", "指定的上章与紧邻正式稿不符。");
  const trial = await loadTrialProse(
    work,
    candidateId && chapterId ? { kind: "candidate", chapterId, candidateId } : undefined,
    1,
  );
  const trialPrevious = trial.get(position - 1);
  const boundary = position - 1 - trial.size;
  const priorRows = historicalRows(chapters, boundary);
  const history = selectHistory(storedBible, priorRows, boundary, position);
  let previousBody: string | undefined;
  let derivedFrom: DerivedFrom | undefined;
  if (trialPrevious) {
    previousBody = trialPrevious.body;
    derivedFrom = {
      kind: "candidate",
      chapterId: trialPrevious.id,
      candidateId,
      sourceHash: sha256(previousBody),
      sourceRevision: trialPrevious.revision,
    };
  } else if (previous) {
    const doc = await readChapter(work, previous.id);
    previousBody = doc.body;
    derivedFrom = {
      kind:
        doc.meta.status === "final" || doc.meta.status === "reviewed" ? doc.meta.status : "drafted",
      chapterId: previous.id,
      sourceHash: sha256(doc.body),
      sourceRevision: doc.meta.revision,
    };
  }
  if (
    serialPrev &&
    (serialPrev.chapterId !== derivedFrom?.chapterId ||
      serialPrev.revision !== derivedFrom.sourceRevision ||
      serialPrev.body !== previousBody)
  )
    throw new AppError("storage.conflict", "分支上章在装包期间发生变化，请重试。");
  return {
    workMeta,
    chapterRaw,
    storedBible,
    chapters,
    plan,
    referenceCards,
    serial,
    revision,
    position,
    bibleStore,
    parsedChapter,
    existingPrefix,
    previousRows,
    previous,
    trial,
    trialPrevious,
    boundary,
    priorRows,
    previousBody,
    derivedFrom,
    ...history,
  };
}

/** Count real Han script, not the catalogue's punctuation-inclusive wordCount. Stop at the threshold. */
export async function previousHanCount(
  work: string,
  rows: readonly ChapterRowView[],
  loaded: ReadonlyMap<string, { body: string }>,
  trialHan: number,
) {
  let total = trialHan;
  for (let end = rows.length; end > 0 && total < 20_000; end -= 8) {
    const counts = await mapFiles(rows.slice(Math.max(0, end - 8), end), async (row) =>
      countHan((loaded.get(row.id) ?? (await readChapter(work, row.id))).body),
    );
    total += counts.reduce((a, b) => a + b, 0);
  }
  return total;
}
