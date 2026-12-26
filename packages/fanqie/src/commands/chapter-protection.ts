import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent, readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import { replayIntents } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { chapterPositionFromId, parseChapterMarkdown } from "../domain/chapter.js";
import { readWorkMeta, type WorkMeta } from "../storage/work.js";

export type Protection = Pick<WorkMeta, "publishedThrough" | "scheduledLocks">;

export function publicationPosition(id: string): number {
  const position = chapterPositionFromId(id);
  if (!/^(?:ch-?|c)?\d+[a-z]?(?:_\d+)?$/i.test(id) || !Number.isSafeInteger(position) || !position)
    throw new AppError("input.invalid", "无法确定已发布章号，请先确认发布范围", { chapterId: id });
  return position;
}

export function assertChapterWritable(meta: Protection, chapterId: string): void {
  const boundary = meta.publishedThrough?.trim();
  if (boundary) {
    const end = publicationPosition(boundary);
    if (chapterPositionFromId(chapterId) <= end)
      throw new AppError("gate.denied", "本章在已发布范围内或章号不明确，请先确认发布范围", {
        chapterId,
        publishedThrough: boundary,
      });
    publicationPosition(chapterId);
  }
  for (const id of meta.scheduledLocks ?? []) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
      throw new AppError("gate.denied", "定时锁章范围不明确，请先核对保护设置");
    if (id.toLowerCase() === chapterId.toLowerCase())
      throw new AppError("gate.denied", "本章已定时锁定，请先确认取消定时保护", { chapterId });
  }
}

export async function assertCurrentChapterWritable(work: string, id: string, meta: Protection) {
  assertChapterWritable(meta, id);
  const raw = await readTextIfExists(await resolveResourcePathAsync(work, "chapters", id + ".md"));
  if (raw === undefined) return;
  const doc = parseChapterMarkdown(raw);
  if (doc.meta.id && doc.meta.id !== id)
    throw new AppError("storage.conflict", "章号与文件名不一致，请核对原稿");
  if (doc.meta.status === "final")
    throw new AppError("gate.denied", "本章已定稿，请先重开为草稿", { chapterId: id });
}

// 通用恢复器会重放整个目录。先在同一作品写锁内核对每一笔待写的正文。
export async function replayProtectedWorkIntents(
  workPath: string,
  lock: LockService = defaultLockService,
) {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const journal = path.join(workPath, ".journal");
    const entries = await fs.readdir(journal, { withFileTypes: true }).catch((error) => {
      if (isEnoent(error)) return [];
      throw error;
    });
    const meta = await readWorkMeta(workPath);
    const chapters = path.resolve(workPath, "chapters").toLowerCase();
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const raw = await readTextIfExists(path.join(journal, entry.name));
      if (!raw) continue;
      let intent;
      try {
        intent = JSON.parse(raw);
      } catch {
        continue;
      } // 损坏日志由通用恢复器隔离。
      if (!Array.isArray(intent?.writes)) continue;
      for (const write of intent.writes) {
        if (
          typeof write?.path !== "string" ||
          path.dirname(path.resolve(write.path)).toLowerCase() !== chapters
        )
          continue;
        if ((await readTextIfExists(write.path)) === write.after) continue;
        const id = path.basename(write.path).replace(/\.md$/i, "");
        await assertCurrentChapterWritable(workPath, id, meta);
      }
    }
    return replayIntents(journal, { allowedRoots: [workPath] });
  });
}
