import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isEnoent,
  readTextIfExists,
  resolveInsideAsync,
  resolveResourcePathAsync,
} from "@zhizhang/core/fs";
import {
  countChineseWords,
  parseChapterMarkdown,
  serializeChapterMarkdown,
  type ChapterDocument,
} from "../domain/chapter.js";

const DEFAULT_MAX_HISTORY_PER_CHAPTER = 20;

export interface ChapterHistorySnapshot {
  fileName: string;
  chapterId: string;
  savedAt: number;
  revision: string;
  wordCount: number;
}

export interface ChapterCollisionHit {
  existingId: string;
  exact: boolean;
}

/**
 * 扫描 chapters/ 目录检测同名或大小写别名章节（兼容 Windows 大小写不敏感文件系统）。
 */
export async function findExistingChapterId(
  workPath: string,
  chapterId: string,
): Promise<ChapterCollisionHit | undefined> {
  const chaptersDir = await resolveInsideAsync(workPath, "chapters");
  let entries: string[];
  try {
    entries = await fs.readdir(chaptersDir);
  } catch (err) {
    if (isEnoent(err)) return undefined;
    throw err;
  }
  const targetLower = chapterId.toLowerCase();
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(".md")) continue;
    const stem = name.slice(0, -3);
    if (stem === chapterId) return { existingId: stem, exact: true };
    if (stem.toLowerCase() === targetLower) return { existingId: stem, exact: false };
  }
  return undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function pruneChapterHistory(
  workPath: string,
  chapterId: string,
  keep = DEFAULT_MAX_HISTORY_PER_CHAPTER,
): Promise<void> {
  const historyDir = await resolveInsideAsync(workPath, "history");
  let entries: string[];
  try {
    entries = await fs.readdir(historyDir);
  } catch (err) {
    if (isEnoent(err)) return;
    throw err;
  }
  const matcher = new RegExp(`^${escapeRegExp(chapterId)}-\\d{15}-.*\\.md$`);
  const matching = entries.filter((name) => matcher.test(name)).sort();
  if (matching.length <= keep) return;
  const toDelete = matching.slice(0, matching.length - keep);
  for (const name of toDelete) {
    await fs.rm(path.join(historyDir, name), { force: true }).catch(() => undefined);
  }
}

/**
 * 在覆盖非空正式章节正文前，将旧正文原子写入 history/ 并按每章上限滚动保留。
 * 必须在 work 写锁内调用。
 */
export async function saveChapterHistorySnapshot(
  workPath: string,
  chapterId: string,
  prev: ChapterDocument,
  clock: Clock = systemClock,
): Promise<string> {
  const rand = crypto.randomBytes(3).toString("hex");
  const stamp = String(clock.now()).padStart(15, "0");
  const fileName = `${chapterId}-${stamp}-${prev.meta.revision}-${rand}.md`;
  const historyFile = await resolveResourcePathAsync(workPath, "history", fileName);
  await atomicWrite(historyFile, serializeChapterMarkdown(prev));
  await pruneChapterHistory(workPath, chapterId);
  return historyFile;
}

/** 列出指定章节保留的历史覆盖快照（按保存时间倒序，最多 20 条）。 */
export async function listChapterHistory(
  workPath: string,
  chapterId: string,
): Promise<ChapterHistorySnapshot[]> {
  const historyDir = await resolveInsideAsync(workPath, "history");
  let entries: string[];
  try {
    entries = await fs.readdir(historyDir);
  } catch (err) {
    if (isEnoent(err)) return [];
    throw err;
  }
  const matcher = new RegExp(
    `^${escapeRegExp(chapterId)}-(\\d{15})-([A-Za-z0-9_-]+)-([a-f0-9]+)\\.md$`,
  );
  const matched = entries
    .map((name) => {
      const m = matcher.exec(name);
      return m ? { fileName: name, savedAt: Number(m[1]), revision: m[2] } : null;
    })
    .filter(
      (item): item is { fileName: string; savedAt: number; revision: string } => item !== null,
    )
    .sort((a, b) => b.savedAt - a.savedAt)
    .slice(0, DEFAULT_MAX_HISTORY_PER_CHAPTER);

  const out: ChapterHistorySnapshot[] = [];
  for (const item of matched) {
    const file = await resolveInsideAsync(historyDir, item.fileName);
    const raw = await readTextIfExists(file);
    if (raw === undefined) continue;
    const parsed = parseChapterMarkdown(raw);
    out.push({
      fileName: item.fileName,
      chapterId,
      savedAt: item.savedAt,
      revision: parsed.meta.revision || item.revision,
      wordCount: countChineseWords(parsed.body),
    });
  }
  return out;
}

/** 按文件名读取指定章节的单个历史覆盖快照正文（严防越界与跨章读取）。 */
export async function readChapterHistorySnapshot(
  workPath: string,
  chapterId: string,
  fileName: string,
): Promise<{ fileName: string; title: string; body: string; revision: string; savedAt: number }> {
  const cleanName = fileName.trim();
  const matcher = new RegExp(`^${escapeRegExp(chapterId)}-(\\d{15})-[A-Za-z0-9_-]+\\.md$`);
  const match = matcher.exec(cleanName);
  if (!match) {
    throw new AppError("input.invalid", `无效的章节历史快照文件名：${fileName}`, {
      chapterId,
      fileName,
    });
  }
  const file = await resolveResourcePathAsync(workPath, "history", cleanName);
  const raw = await readTextIfExists(file);
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到章节历史快照：${cleanName}`, {
      chapterId,
      fileName: cleanName,
    });
  }
  const parsed = parseChapterMarkdown(raw);
  return {
    fileName: cleanName,
    title: parsed.meta.title,
    body: parsed.body,
    revision: parsed.meta.revision,
    savedAt: Number(match[1]),
  };
}
