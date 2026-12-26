import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  contentRevision,
  resolveResourcePathAsync,
  readTextIfExists,
} from "@zhizhang/core/fs";
import {
  syncChapterIndex,
  upsertChapterIndexEntry,
  type ParsedChapterIndexInput,
} from "../storage/chapter-index.js";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import {
  chapterPositionFromId,
  countChineseWords,
  parseChapterMarkdown,
  ChapterFrontMatterSchema,
  serializeChapterMarkdown,
  type ChapterDocument,
  type ChapterFrontMatter,
} from "../domain/chapter.js";
import {
  assertCanFinalize,
  CHAPTER_STATUSES,
  downgradeOnEdit,
  type ChapterStatus,
} from "../domain/status.js";
import { alignTwoLevel, classifyHunks, createLearningStore } from "../learning/index.js";
import { readWorkMeta } from "../storage/work.js";
import type { ChapterRowView } from "../view/snapshot.js";
import { findExistingChapterId, saveChapterHistorySnapshot } from "./chapter-history.js";
import { assertChapterWritable } from "./chapter-protection.js";

// 用同一字段顺序计算读写版本，避免对象属性顺序影响校验。
export function chapterRevision(doc: ChapterDocument): string {
  const meta = ChapterFrontMatterSchema({ ...doc.meta, revision: "" }, "chapter.frontmatter");
  return contentRevision(JSON.stringify([meta, doc.body]), { prefix: "rev-", length: 24 });
}

function parseStoredChapter(raw: string): ChapterDocument {
  const doc = parseChapterMarkdown(raw);
  const stored = doc.meta.revision;
  doc.meta.revision = chapterRevision(doc);
  // 已审版必须和当前完整章题、正文及元数据一致。保留 final 的只读锁，不自动重开或改原件。
  if (
    (doc.meta.status === "final" || doc.meta.status === "reviewed" || doc.meta.editorPass) &&
    stored !== doc.meta.revision
  ) {
    doc.approvalChanged = true;
    doc.meta.editorPass = false;
    doc.meta.review = undefined;
  }
  return doc;
}

const CHAPTER_STATUS_SET = new Set<string>(CHAPTER_STATUSES);

function normalizeChapterStatus(raw: string): ChapterStatus {
  if (CHAPTER_STATUS_SET.has(raw)) {
    for (const candidate of CHAPTER_STATUSES) {
      if (candidate === raw) return candidate;
    }
  }
  return "drafted";
}

export function chapterDocToRow(doc: ChapterDocument, fallbackId = doc.meta.id): ChapterRowView {
  const id = doc.meta.id || fallbackId;
  return {
    id,
    title: doc.meta.title || id,
    position: chapterPositionFromId(id),
    status: doc.meta.status,
    wordCount: countChineseWords(doc.body),
    revision: doc.meta.revision,
  };
}

export function parseChapterForIndex(id: string, raw: string): ParsedChapterIndexInput {
  const doc = parseStoredChapter(raw);
  return { ...chapterDocToRow(doc, id), body: doc.body };
}

export async function listChapters(
  workPath: string,
  options?: { readonly?: boolean },
): Promise<ChapterRowView[]> {
  const indexed = await syncChapterIndex(workPath, parseChapterForIndex, options);
  return indexed.map((row) => ({
    id: row.id,
    title: row.title,
    position: row.position,
    status: normalizeChapterStatus(row.status),
    wordCount: row.wordCount,
    revision: row.revision,
  }));
}

export async function readChapter(workPath: string, chapterId: string): Promise<ChapterDocument> {
  const filePath = await resolveResourcePathAsync(workPath, "chapters", `${chapterId}.md`);
  const raw = await readTextIfExists(filePath);
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到章节：${chapterId}`, { chapterId });
  }
  const doc = parseStoredChapter(raw);
  if (!doc.meta.id) doc.meta.id = chapterId;
  return doc;
}

export async function saveChapter(
  workPath: string,
  input: {
    chapterId: string;
    title?: string;
    body: string;
    expectedRevision?: string;
    status?: ChapterStatus;
    outline?: Record<string, string>;
    createOnly?: boolean;
    allowEmpty?: boolean;
  },
  lock: LockService = defaultLockService,
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    assertChapterWritable(await readWorkMeta(workPath), input.chapterId);
    const collision = await findExistingChapterId(workPath, input.chapterId);
    if (collision && !collision.exact) {
      throw new AppError(
        "storage.conflict",
        `章节编号与已有章节大小写冲突：${collision.existingId}`,
        { chapterId: input.chapterId, existingId: collision.existingId },
      );
    }

    const filePath = await resolveResourcePathAsync(workPath, "chapters", `${input.chapterId}.md`);
    const existingRaw = await readTextIfExists(filePath);
    const prev = existingRaw !== undefined ? parseStoredChapter(existingRaw) : undefined;
    if (prev?.meta.id && prev.meta.id !== input.chapterId)
      throw new AppError("storage.conflict", "章号与文件名不一致，请核对原稿");

    if ((prev || collision) && input.createOnly) {
      throw new AppError("storage.conflict", "章节已存在，不能按新建写入", {
        chapterId: input.chapterId,
      });
    }

    if (
      prev &&
      prev.body.trim().length > 0 &&
      input.body.trim().length === 0 &&
      !input.allowEmpty
    ) {
      throw new AppError("input.invalid", "拒绝用空正文覆盖已有章节", {
        chapterId: input.chapterId,
      });
    }

    assertRevisionMatch(
      input.expectedRevision,
      prev?.meta.revision ?? "",
      "章节版本已变更，请刷新后重试",
      { allowEmptyExpected: true, requireExpected: Boolean(prev) },
    );

    if (prev?.meta.status === "final")
      throw new AppError("gate.denied", "本章已定稿，请先重开为草稿");
    const bodyChanged = !prev || prev.body !== input.body;
    const nextTitle = input.title ?? prev?.meta.title ?? input.chapterId;
    const nextOutline = input.outline ?? prev?.meta.outline;
    const changed =
      bodyChanged ||
      prev?.meta.title !== nextTitle ||
      JSON.stringify(prev?.meta.outline) !== JSON.stringify(nextOutline);
    if (prev && changed)
      await saveChapterHistorySnapshot(workPath, input.chapterId, prev, systemClock);
    const nextStatus: ChapterStatus =
      input.status ??
      (prev ? (changed ? downgradeOnEdit(prev.meta.status) : prev.meta.status) : "drafted");
    const meta: ChapterFrontMatter = {
      id: input.chapterId,
      title: nextTitle,
      status: nextStatus,
      revision: "",
      outline: nextOutline,
      scenes: prev?.meta.scenes,
      review: changed ? undefined : prev?.meta.review,
      editorPass: changed ? false : prev?.meta.editorPass,
      editorRejections: prev?.meta.editorRejections,
      ...(nextStatus === "final"
        ? { finalizedAt: prev?.meta.finalizedAt ?? systemClock.iso() }
        : {}),
    };

    const doc: ChapterDocument = { meta, body: input.body };
    doc.meta.revision = chapterRevision(doc);
    if ((await readTextIfExists(filePath)) !== existingRaw)
      throw new AppError("storage.conflict", "保存历史期间稿件发生变化");
    await atomicWrite(filePath, serializeChapterMarkdown(doc));
    await upsertChapterIndexEntry(workPath, filePath, {
      ...chapterDocToRow(doc, input.chapterId),
      body: doc.body,
    });
    return doc;
  });
}

export async function reopenChapter(
  workPath: string,
  chapterId: string,
  expectedRevision: string,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
) {
  return lock.write({ kind: "work", path: workPath }, async () => {
    assertChapterWritable(await readWorkMeta(workPath), chapterId);
    const doc = await readChapter(workPath, chapterId);
    assertRevisionMatch(expectedRevision, doc.meta.revision, "稿件已更新，请刷新后重新确认", {
      requireExpected: true,
    });
    if (doc.meta.status !== "final") throw new AppError("gate.denied", "仅已定稿章节可重开");
    const file = await resolveResourcePathAsync(workPath, "chapters", chapterId + ".md");
    await saveChapterHistorySnapshot(workPath, chapterId, doc, clock);
    const next: ChapterDocument = {
      body: doc.body,
      meta: {
        ...doc.meta,
        status: "drafted",
        editorPass: false,
        review: undefined,
        finalizedAt: undefined,
        editorRejections: 0,
      },
    };
    next.meta.revision = chapterRevision(next);
    const current = await readChapter(workPath, chapterId);
    assertRevisionMatch(expectedRevision, current.meta.revision, "保存历史期间稿件发生变化", {
      requireExpected: true,
    });
    await atomicWrite(file, serializeChapterMarkdown(next));
    const row = chapterDocToRow(next);
    await upsertChapterIndexEntry(workPath, file, { ...row, body: next.body });
    return row;
  });
}

export async function reviewChapter(
  workPath: string,
  input: {
    chapterId: string;
    verdict: "pass" | "revise" | "reject";
    quotes?: string[];
    expectedRevision?: string;
  },
  lock: LockService = defaultLockService,
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    assertChapterWritable(await readWorkMeta(workPath), input.chapterId);
    const doc = await readChapter(workPath, input.chapterId);
    assertRevisionMatch(input.expectedRevision, doc.meta.revision, "章节版本已变更，无法标记审读", {
      requireExpected: true,
    });

    if (doc.meta.status === "final") throw new AppError("gate.denied", "定稿章节需先重开再审读");
    const round = (doc.meta.review?.round ?? 0) + 1;
    const updated: ChapterDocument = {
      meta: {
        ...doc.meta,
        status: "reviewed",
        review: {
          round,
          verdict: input.verdict,
          quotes: input.quotes ?? [],
          at: systemClock.iso(),
        },
        editorPass: input.verdict === "pass",
      },
      body: doc.body,
    };

    const filePath = await resolveResourcePathAsync(workPath, "chapters", `${input.chapterId}.md`);
    updated.meta.revision = chapterRevision(updated);
    await atomicWrite(filePath, serializeChapterMarkdown(updated));
    await upsertChapterIndexEntry(workPath, filePath, {
      ...chapterDocToRow(updated, input.chapterId),
      body: updated.body,
    });
    return updated;
  });
}

export async function finalizeChapter(
  workPath: string,
  input: { chapterId: string; expectedRevision?: string },
  lock: LockService = defaultLockService,
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const workMeta = await readWorkMeta(workPath);
    assertChapterWritable(workMeta, input.chapterId);
    const doc = await readChapter(workPath, input.chapterId);
    assertRevisionMatch(input.expectedRevision, doc.meta.revision, "章节版本已变更，无法定稿", {
      requireExpected: true,
    });

    if (doc.approvalChanged)
      throw new AppError("storage.conflict", "审读后正文、标题或元数据已变动，请重新审读");
    assertCanFinalize({
      status: doc.meta.status,
      requireEditorPass: workMeta.settings.requireEditorPass,
      editorPass: doc.meta.editorPass,
      editorRejections: doc.meta.editorRejections,
      reviewVerdict: doc.meta.review?.verdict,
    });

    const updated: ChapterDocument = {
      meta: {
        ...doc.meta,
        status: "final",
        finalizedAt: systemClock.iso(),
      },
      body: doc.body,
    };

    const filePath = await resolveResourcePathAsync(workPath, "chapters", `${input.chapterId}.md`);
    updated.meta.revision = chapterRevision(updated);
    await atomicWrite(filePath, serializeChapterMarkdown(updated));
    await upsertChapterIndexEntry(workPath, filePath, {
      ...chapterDocToRow(updated, input.chapterId),
      body: updated.body,
    });
    return updated;
  });
}

export async function recordChapterEditLearning(
  workPath: string,
  input: {
    chapterId: string;
    beforeBody: string;
    afterBody: string;
    nowIso?: string;
    proposeOnly?: boolean;
  },
  lock: LockService = defaultLockService,
): Promise<{ recorded: number }> {
  const edits = classifyHunks(alignTwoLevel(input.beforeBody, input.afterBody));
  if (edits.length === 0) return { recorded: 0 };
  await createLearningStore(lock).record(workPath, edits, {
    chapter: input.chapterId,
    nowIso: input.nowIso ?? systemClock.iso(),
    proposeOnly: input.proposeOnly ?? true,
  });
  return { recorded: edits.length };
}
