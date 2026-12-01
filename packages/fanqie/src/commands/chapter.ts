import fs from "node:fs/promises";
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  contentRevision,
  isEnoent,
  resolveResourcePath,
  readTextIfExists,
} from "@zhizhang/core/fs";
import { createLockService, type LockService } from "@zhizhang/core/lock";
import {
  chapterPositionFromId,
  countChineseWords,
  parseChapterMarkdown,
  serializeChapterMarkdown,
  type ChapterDocument,
  type ChapterFrontMatter,
} from "../domain/chapter.js";
import { assertCanFinalize, downgradeOnEdit, type ChapterStatus } from "../domain/status.js";
import { alignTwoLevel, classifyHunks, createLearningStore } from "../learning/index.js";
import { readWorkMeta } from "../storage/work.js";
import type { ChapterRowView } from "../view/snapshot.js";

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

export async function listChapters(workPath: string): Promise<ChapterRowView[]> {
  const dir = path.join(workPath, "chapters");
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", `无法读取章节目录：${dir}`, { dir });
  }

  const rows: ChapterRowView[] = [];
  for (const file of files) {
    if (!file.endsWith(".md")) continue;
    const id = file.slice(0, -3);
    const raw = await readTextIfExists(path.join(dir, file));
    if (raw === undefined) continue;
    rows.push(chapterDocToRow(parseChapterMarkdown(raw), id));
  }
  return rows.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

export async function readChapter(workPath: string, chapterId: string): Promise<ChapterDocument> {
  const filePath = resolveResourcePath(workPath, "chapters", `${chapterId}.md`);
  const raw = await readTextIfExists(filePath);
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到章节：${chapterId}`, { chapterId });
  }
  const doc = parseChapterMarkdown(raw);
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
  },
  lock: LockService = createLockService(systemClock),
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const filePath = resolveResourcePath(workPath, "chapters", `${input.chapterId}.md`);
    const existingRaw = await readTextIfExists(filePath);
    const prev = existingRaw ? parseChapterMarkdown(existingRaw) : undefined;

    if (prev) {
      assertRevisionMatch(
        input.expectedRevision,
        prev.meta.revision,
        "章节版本已变更，请刷新后重试",
      );
    }

    const bodyChanged = !prev || prev.body !== input.body;
    const nextStatus: ChapterStatus =
      input.status ??
      (prev ? (bodyChanged ? downgradeOnEdit(prev.meta.status) : prev.meta.status) : "drafted");
    const nextTitle = input.title ?? prev?.meta.title ?? input.chapterId;
    const nextOutline = input.outline ?? prev?.meta.outline;
    const nextRevision = contentRevision(
      JSON.stringify({ title: nextTitle, outline: nextOutline ?? null, body: input.body }),
      { prefix: "rev-", length: 8 },
    );

    const meta: ChapterFrontMatter = {
      id: input.chapterId,
      title: nextTitle,
      status: nextStatus,
      revision: nextRevision,
      outline: nextOutline,
      scenes: prev?.meta.scenes,
      review: prev?.meta.review,
      editorPass: bodyChanged ? false : prev?.meta.editorPass,
      editorRejections: prev?.meta.editorRejections,
      ...(nextStatus === "final"
        ? { finalizedAt: prev?.meta.finalizedAt ?? systemClock.iso() }
        : {}),
    };

    const doc: ChapterDocument = { meta, body: input.body };
    await atomicWrite(filePath, serializeChapterMarkdown(doc));
    return doc;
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
  lock: LockService = createLockService(systemClock),
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const doc = await readChapter(workPath, input.chapterId);
    assertRevisionMatch(input.expectedRevision, doc.meta.revision, "章节版本已变更，无法标记审读");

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

    await atomicWrite(
      resolveResourcePath(workPath, "chapters", `${input.chapterId}.md`),
      serializeChapterMarkdown(updated),
    );
    return updated;
  });
}

export async function finalizeChapter(
  workPath: string,
  input: { chapterId: string; expectedRevision?: string },
  lock: LockService = createLockService(systemClock),
): Promise<ChapterDocument> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const workMeta = await readWorkMeta(workPath);
    const doc = await readChapter(workPath, input.chapterId);
    assertRevisionMatch(input.expectedRevision, doc.meta.revision, "章节版本已变更，无法定稿");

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

    await atomicWrite(
      resolveResourcePath(workPath, "chapters", `${input.chapterId}.md`),
      serializeChapterMarkdown(updated),
    );
    return updated;
  });
}

export async function recordChapterEditLearning(
  workPath: string,
  input: { chapterId: string; beforeBody: string; afterBody: string; nowIso?: string },
  lock: LockService = createLockService(systemClock),
): Promise<{ recorded: number }> {
  const edits = classifyHunks(alignTwoLevel(input.beforeBody, input.afterBody));
  if (edits.length === 0) return { recorded: 0 };
  await createLearningStore(lock).record(workPath, edits, {
    chapter: input.chapterId,
    nowIso: input.nowIso ?? systemClock.iso(),
  });
  return { recorded: edits.length };
}
