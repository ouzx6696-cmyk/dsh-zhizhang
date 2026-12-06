import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { WORKSPACE_META_DIR } from "../paths.js";
import { buildCjkFtsQuery, toCjkSearchText } from "./cjk-fts.js";
import { numCol, strCol, withIndexDb, type SqlRow } from "./sqlite-helpers.js";

export interface ChapterIndexRow {
  id: string;
  title: string;
  position: number;
  status: string;
  wordCount: number;
  revision: string;
}

export interface ParsedChapterIndexInput extends ChapterIndexRow {
  body: string;
}

const SCHEMA_VERSION = "1";
const WORKSPACE_INDEX_SQL = `
  DROP TABLE IF EXISTS chapter_meta;
  DROP TABLE IF EXISTS chapters_fts;
  CREATE TABLE chapter_meta (
    id TEXT PRIMARY KEY,
    file_name TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL,
    title TEXT NOT NULL,
    position INTEGER NOT NULL,
    status TEXT NOT NULL,
    word_count INTEGER NOT NULL,
    revision TEXT NOT NULL
  );
  CREATE INDEX idx_chapter_pos ON chapter_meta (position, id);
  CREATE VIRTUAL TABLE chapters_fts USING fts5(
    id UNINDEXED,
    title_grams,
    body_grams,
    tokenize='unicode61'
  );
`;

const STAT_BATCH = 64;
const PARSE_BATCH = 32;

function dbPathFor(workPath: string): string {
  return path.join(workPath, WORKSPACE_META_DIR, "index.sqlite");
}

interface StatEntry {
  id: string;
  fileName: string;
  filePath: string;
  mtimeMs: number;
  size: number;
}

async function statChapterFiles(workPath: string): Promise<StatEntry[]> {
  const dir = path.join(workPath, "chapters");
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", `无法读取章节目录：${dir}`, { dir });
  }
  const mdFiles = files.filter((file) => file.endsWith(".md"));
  const out: StatEntry[] = [];
  for (let i = 0; i < mdFiles.length; i += STAT_BATCH) {
    const batch = mdFiles.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      batch.map(async (fileName): Promise<StatEntry | undefined> => {
        const filePath = path.join(dir, fileName);
        const st = await fs.stat(filePath).catch(() => undefined);
        if (!st || !st.isFile()) return undefined;
        return {
          id: fileName.slice(0, -3),
          fileName,
          filePath,
          mtimeMs: st.mtimeMs,
          size: st.size,
        };
      }),
    );
    for (const entry of stats) {
      if (entry) out.push(entry);
    }
  }
  return out;
}

function rowToIndexRow(row: SqlRow): ChapterIndexRow {
  return {
    id: strCol(row, "id"),
    title: strCol(row, "title"),
    position: numCol(row, "position"),
    status: strCol(row, "status"),
    wordCount: numCol(row, "word_count"),
    revision: strCol(row, "revision"),
  };
}

function sortRows(rows: ChapterIndexRow[]): ChapterIndexRow[] {
  return rows.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

async function readAllFallback(
  entries: readonly StatEntry[],
  parseFile: (id: string, raw: string) => ParsedChapterIndexInput,
): Promise<ChapterIndexRow[]> {
  const rows: ChapterIndexRow[] = [];
  for (let i = 0; i < entries.length; i += PARSE_BATCH) {
    const batch = entries.slice(i, i + PARSE_BATCH);
    const parsed = await Promise.all(
      batch.map(async (entry): Promise<ChapterIndexRow | undefined> => {
        const raw = await readTextIfExists(entry.filePath);
        if (raw === undefined) return undefined;
        const item = parseFile(entry.id, raw);
        return {
          id: item.id,
          title: item.title,
          position: item.position,
          status: item.status,
          wordCount: item.wordCount,
          revision: item.revision,
        };
      }),
    );
    for (const row of parsed) {
      if (row) rows.push(row);
    }
  }
  return sortRows(rows);
}

export interface IndexAccessOptions {
  readonly?: boolean;
}

/**
 * 增量同步作品章节元数据与 FTS5 索引，返回按 position 升序排列的章节行视图。
 * 磁盘 Markdown 为唯一真源；只读目录或 SQLite 不可用时自动回退直接扫描。
 */
export async function syncChapterIndex(
  workPath: string,
  parseFile: (id: string, raw: string) => ParsedChapterIndexInput,
  options?: IndexAccessOptions,
): Promise<ChapterIndexRow[]> {
  const entries = await statChapterFiles(workPath);
  if (options?.readonly) {
    return readAllFallback(entries, parseFile);
  }
  const dbPath = dbPathFor(workPath);

  try {
    const currentMap = new Map<string, { mtimeMs: number; size: number }>();
    withIndexDb(dbPath, WORKSPACE_INDEX_SQL, SCHEMA_VERSION, (db) => {
      const rows = db.prepare("SELECT id, mtime_ms, size FROM chapter_meta").all();
      for (const row of rows) {
        currentMap.set(strCol(row, "id"), {
          mtimeMs: numCol(row, "mtime_ms"),
          size: numCol(row, "size"),
        });
      }
    });

    const entryIds = new Set(entries.map((e) => e.id));
    const removedIds = [...currentMap.keys()].filter((id) => !entryIds.has(id));
    const dirty = entries.filter((entry) => {
      const prev = currentMap.get(entry.id);
      return !prev || prev.mtimeMs !== entry.mtimeMs || prev.size !== entry.size;
    });

    const updates: Array<{ stat: StatEntry; parsed: ParsedChapterIndexInput }> = [];
    for (let i = 0; i < dirty.length; i += PARSE_BATCH) {
      const batch = dirty.slice(i, i + PARSE_BATCH);
      const readBatch = await Promise.all(
        batch.map(async (entry) => {
          const raw = await readTextIfExists(entry.filePath);
          if (raw === undefined) return undefined;
          return { stat: entry, parsed: parseFile(entry.id, raw) };
        }),
      );
      for (const item of readBatch) {
        if (item) updates.push(item);
      }
    }

    return withIndexDb(dbPath, WORKSPACE_INDEX_SQL, SCHEMA_VERSION, (db) => {
      if (removedIds.length > 0 || updates.length > 0) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const delMeta = db.prepare("DELETE FROM chapter_meta WHERE id = ?");
          const delFts = db.prepare("DELETE FROM chapters_fts WHERE id = ?");
          for (const id of removedIds) {
            delMeta.run(id);
            delFts.run(id);
          }
          const upsertMeta = db.prepare(
            `INSERT OR REPLACE INTO chapter_meta
             (id, file_name, mtime_ms, size, title, position, status, word_count, revision)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          );
          const insFts = db.prepare(
            "INSERT INTO chapters_fts (id, title_grams, body_grams) VALUES (?, ?, ?)",
          );
          for (const { stat, parsed } of updates) {
            upsertMeta.run(
              parsed.id,
              stat.fileName,
              stat.mtimeMs,
              stat.size,
              parsed.title,
              parsed.position,
              parsed.status,
              parsed.wordCount,
              parsed.revision,
            );
            delFts.run(parsed.id);
            insFts.run(parsed.id, toCjkSearchText(parsed.title), toCjkSearchText(parsed.body));
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      }
      const rows = db
        .prepare(
          "SELECT id, title, position, status, word_count, revision FROM chapter_meta ORDER BY position ASC, id ASC",
        )
        .all();
      return rows.map(rowToIndexRow);
    });
  } catch {
    return readAllFallback(entries, parseFile);
  }
}

/** 写入或更新单个章节的索引记录，避免同毫秒同字节修改时命中陈旧缓存。 */
export async function upsertChapterIndexEntry(
  workPath: string,
  filePath: string,
  entry: ParsedChapterIndexInput,
  options?: IndexAccessOptions,
): Promise<void> {
  if (options?.readonly) return;
  try {
    const st = await fs.stat(filePath).catch(() => undefined);
    if (!st) return;
    const dbPath = dbPathFor(workPath);
    const fileName = path.basename(filePath);
    withIndexDb(dbPath, WORKSPACE_INDEX_SQL, SCHEMA_VERSION, (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `INSERT OR REPLACE INTO chapter_meta
           (id, file_name, mtime_ms, size, title, position, status, word_count, revision)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          entry.id,
          fileName,
          st.mtimeMs,
          st.size,
          entry.title,
          entry.position,
          entry.status,
          entry.wordCount,
          entry.revision,
        );
        db.prepare("DELETE FROM chapters_fts WHERE id = ?").run(entry.id);
        db.prepare("INSERT INTO chapters_fts (id, title_grams, body_grams) VALUES (?, ?, ?)").run(
          entry.id,
          toCjkSearchText(entry.title),
          toCjkSearchText(entry.body),
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    });
  } catch {
    // 只读工作区等场景允许跳过索引写入
  }
}

/** 从章节索引中移除已删除或重命名的章节。 */
export async function removeChapterIndexEntries(
  workPath: string,
  ids: readonly string[],
  options?: IndexAccessOptions,
): Promise<void> {
  if (options?.readonly || ids.length === 0) return;
  try {
    const dbPath = dbPathFor(workPath);
    withIndexDb(dbPath, WORKSPACE_INDEX_SQL, SCHEMA_VERSION, (db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const delMeta = db.prepare("DELETE FROM chapter_meta WHERE id = ?");
        const delFts = db.prepare("DELETE FROM chapters_fts WHERE id = ?");
        for (const id of ids) {
          delMeta.run(id);
          delFts.run(id);
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    });
  } catch {
    // best-effort index cleanup
  }
}

/**
 * 利用 FTS5 检索可能包含任意查询词的章节 id（按 BM25 相关性排序，可选限制 position < beforePosition）；
 * 若查询含单字或索引不可用则返回 null 以便回退全量扫描。
 */
export async function searchChapterIndex(
  workPath: string,
  terms: readonly string[],
  limit: number,
  parseFile: (id: string, raw: string) => ParsedChapterIndexInput,
  options?: IndexAccessOptions & { beforePosition?: number },
): Promise<string[] | null> {
  if (options?.readonly) return null;
  const ftsQuery = buildCjkFtsQuery(terms);
  if (!ftsQuery) return null;
  await syncChapterIndex(workPath, parseFile);
  try {
    const dbPath = dbPathFor(workPath);
    const beforePosition = options?.beforePosition;
    const capped = Math.max(1, Math.floor(limit));
    return withIndexDb(dbPath, WORKSPACE_INDEX_SQL, SCHEMA_VERSION, (db) => {
      const rows =
        typeof beforePosition === "number" && Number.isFinite(beforePosition)
          ? db
              .prepare(
                `SELECT m.id AS id
                 FROM chapters_fts f
                 JOIN chapter_meta m ON m.id = f.id
                 WHERE chapters_fts MATCH ? AND m.position < ?
                 ORDER BY bm25(chapters_fts) ASC, m.position ASC, m.id ASC
                 LIMIT ?`,
              )
              .all(ftsQuery, beforePosition, capped)
          : db
              .prepare(
                `SELECT m.id AS id
                 FROM chapters_fts f
                 JOIN chapter_meta m ON m.id = f.id
                 WHERE chapters_fts MATCH ?
                 ORDER BY bm25(chapters_fts) ASC, m.position ASC, m.id ASC
                 LIMIT ?`,
              )
              .all(ftsQuery, capped);
      return rows.map((row) => strCol(row, "id"));
    });
  } catch {
    return null;
  }
}
