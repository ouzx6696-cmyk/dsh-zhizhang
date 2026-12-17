import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { classify } from "../errors/classify.js";
import { AppError } from "../errors/app-error.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { buildCjkFtsQuery, toCjkSearchText } from "./cjk-fts.js";
import {
  numCol,
  strCol,
  withIndexDb,
  withWriteTransaction,
  type SqlRow,
} from "./sqlite-helpers.js";

export interface DocumentIndexRow {
  id: string;
  title: string;
  position: number;
  status: string;
  wordCount: number;
  revision: string;
}

export interface ParsedDocumentIndexInput extends DocumentIndexRow {
  body: string;
}

export interface DocumentCollectionSpec {
  dbPath: string;
  docsDir: string;
  extension?: string;
}

const SCHEMA_VERSION = "4";
const DOCUMENT_INDEX_SQL = `
  DROP TABLE IF EXISTS chapter_meta;
  DROP TABLE IF EXISTS chapters_fts;
  DROP TABLE IF EXISTS doc_meta;
  DROP TABLE IF EXISTS docs_fts;
  CREATE TABLE doc_meta (
    doc_key INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    file_stamp TEXT NOT NULL,
    size INTEGER NOT NULL,
    title TEXT NOT NULL,
    position INTEGER NOT NULL,
    status TEXT NOT NULL,
    word_count INTEGER NOT NULL,
    revision TEXT NOT NULL
  );
  CREATE INDEX idx_doc_pos ON doc_meta (position, id);
  CREATE VIRTUAL TABLE docs_fts USING fts5(
    id UNINDEXED,
    title_grams,
    body_grams,
    tokenize='unicode61'
  );
`;

const STAT_BATCH = 64;
const PARSE_BATCH = 32;

// Only derived row metadata is retained. Every call still enumerates and stats the files.
type DocumentParser = (id: string, raw: string) => ParsedDocumentIndexInput;
const readonlyRows = new WeakMap<
  DocumentParser,
  Map<string, { stamp: string; row: DocumentIndexRow }>
>();
const MAX_READONLY_ROWS = 4096;

interface StatEntry {
  stamp: string;
  id: string;
  fileName: string;
  filePath: string;
  size: number;
}

async function statCollectionFiles(spec: DocumentCollectionSpec): Promise<StatEntry[]> {
  const dir = spec.docsDir;
  const ext = spec.extension ?? ".md";
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", `无法读取文档目录：${dir}`, { dir });
  }
  const matched = files.filter((file) => file.endsWith(ext));
  const out: StatEntry[] = [];
  for (let i = 0; i < matched.length; i += STAT_BATCH) {
    const batch = matched.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      batch.map(async (fileName): Promise<StatEntry | undefined> => {
        const filePath = path.join(dir, fileName);
        const st = await fs.stat(filePath).catch((err) => {
          if (isEnoent(err)) return undefined;
          throw classify(err);
        });
        if (!st || !st.isFile()) return undefined;
        return {
          id: fileName.slice(0, -ext.length),
          fileName,
          filePath,
          stamp: [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(":"),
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

function rowToIndexRow(row: SqlRow): DocumentIndexRow {
  return {
    id: strCol(row, "id"),
    title: strCol(row, "title"),
    position: numCol(row, "position"),
    status: strCol(row, "status"),
    wordCount: numCol(row, "word_count"),
    revision: strCol(row, "revision"),
  };
}

function sortRows(rows: DocumentIndexRow[]): DocumentIndexRow[] {
  return rows.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

async function readAllFallback(
  entries: readonly StatEntry[],
  parseFile: DocumentParser,
): Promise<DocumentIndexRow[]> {
  const rows: DocumentIndexRow[] = [];
  let cache = readonlyRows.get(parseFile);
  if (!cache) {
    cache = new Map();
    readonlyRows.set(parseFile, cache);
  }
  const metadata = cache;
  // 整批命中时无需为每份文档再构造异步任务。缓存只提供复制后的行视图。
  if (entries.length <= metadata.size) {
    for (const entry of entries) {
      const match = metadata.get(entry.filePath);
      if (match?.stamp !== entry.stamp) break;
      rows.push({ ...match.row });
    }
    if (rows.length === entries.length) return sortRows(rows);
    rows.length = 0;
  }
  for (let i = 0; i < entries.length; i += PARSE_BATCH) {
    const batch = entries.slice(i, i + PARSE_BATCH);
    const parsed = await Promise.all(
      batch.map(async (entry): Promise<DocumentIndexRow | undefined> => {
        const cached = metadata.get(entry.filePath);
        if (entry.stamp && cached?.stamp === entry.stamp) return { ...cached.row };
        const raw = await readTextIfExists(entry.filePath);
        if (raw === undefined) return undefined;
        const item = parseFile(entry.id, raw);
        const row = {
          id: item.id,
          title: item.title,
          position: item.position,
          status: item.status,
          wordCount: item.wordCount,
          revision: item.revision,
        };
        if (!entry.stamp || i >= MAX_READONLY_ROWS) return row;
        if (metadata.size >= MAX_READONLY_ROWS && !cached) {
          const oldest = metadata.keys().next();
          if (!oldest.done) metadata.delete(oldest.value);
        }
        metadata.set(entry.filePath, { stamp: entry.stamp, row });
        return { ...row };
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

interface PreparedDocument {
  fileName: string;
  stamp: string;
  size: number;
  row: DocumentIndexRow;
  titleGrams: string;
  bodyGrams: string;
}

function prepareDocument(
  stat: Pick<StatEntry, "fileName" | "stamp" | "size">,
  parsed: ParsedDocumentIndexInput,
): PreparedDocument {
  const { body, ...row } = parsed;
  return {
    fileName: stat.fileName,
    stamp: stat.stamp,
    size: stat.size,
    row,
    titleGrams: toCjkSearchText(row.title),
    bodyGrams: toCjkSearchText(body),
  };
}

// FTS 的 id 是 UNINDEXED。让两个表共用稳定的整数键，避免每次插入先全表扫描删除。
function applyChanges(
  db: DatabaseSync,
  removedIds: readonly string[],
  updates: readonly PreparedDocument[],
): void {
  if (!removedIds.length && !updates.length) return;
  withWriteTransaction(db, () => {
    if (removedIds.length) {
      const delMeta = db.prepare("DELETE FROM doc_meta WHERE id = ? RETURNING doc_key");
      const delFts = db.prepare("DELETE FROM docs_fts WHERE rowid = ?");
      for (const id of removedIds) {
        const old = delMeta.get(id);
        if (old) delFts.run(numCol(old, "doc_key"));
      }
    }
    if (!updates.length) return;
    const upsert = db.prepare(
      `INSERT INTO doc_meta (id, file_name, file_stamp, size, title, position, status, word_count, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         file_name=excluded.file_name, file_stamp=excluded.file_stamp, size=excluded.size,
         title=excluded.title, position=excluded.position, status=excluded.status,
         word_count=excluded.word_count, revision=excluded.revision
       RETURNING doc_key`,
    );
    const index = db.prepare(
      "INSERT OR REPLACE INTO docs_fts (rowid, id, title_grams, body_grams) VALUES (?, ?, ?, ?)",
    );
    for (const { fileName, stamp, size, row, titleGrams, bodyGrams } of updates) {
      const written = upsert.get(
        row.id,
        fileName,
        stamp,
        size,
        row.title,
        row.position,
        row.status,
        row.wordCount,
        row.revision,
      );
      if (!written) throw new AppError("storage.io", "文档索引写入失败");
      index.run(numCol(written, "doc_key"), row.id, titleGrams, bodyGrams);
    }
  });
}

const READ_INDEX_SQL =
  "SELECT id, file_stamp, size, title, position, status, word_count, revision FROM doc_meta ORDER BY position, id";

/**
 * 增量同步通用文档集合元数据与 FTS5 索引，返回按 position 升序排列的行视图。
 * 磁盘文件为唯一真源；只读目录或 SQLite 不可用时自动回退直接扫描。
 */
export async function syncDocumentIndex(
  spec: DocumentCollectionSpec,
  parseFile: DocumentParser,
  options?: IndexAccessOptions,
): Promise<DocumentIndexRow[]> {
  const entries = await statCollectionFiles(spec);
  if (options?.readonly) return readAllFallback(entries, parseFile);
  let current: SqlRow[];
  try {
    current = withIndexDb(spec.dbPath, DOCUMENT_INDEX_SQL, SCHEMA_VERSION, (db) =>
      db.prepare(READ_INDEX_SQL).all(),
    );
  } catch {
    return readAllFallback(entries, parseFile);
  }

  const pending = new Map(entries.map((entry) => [entry.id, entry]));
  const removedIds: string[] = [];
  for (const row of current) {
    const id = strCol(row, "id");
    const entry = pending.get(id);
    if (!entry) removedIds.push(id);
    else if (entry.stamp === strCol(row, "file_stamp") && entry.size === numCol(row, "size"))
      pending.delete(id);
  }
  if (!pending.size && !removedIds.length) return current.map(rowToIndexRow);
  const dirty = [...pending.values()];
  const updates: PreparedDocument[] = [];
  for (let i = 0; i < dirty.length; i += PARSE_BATCH) {
    const batch = dirty.slice(i, i + PARSE_BATCH);
    const readBatch = await Promise.all(
      batch.map(async (entry) => {
        const raw = await readTextIfExists(entry.filePath);
        if (raw === undefined)
          throw new AppError("storage.conflict", "文档在读取期间已移走，请刷新重试", {
            id: entry.id,
          });
        return prepareDocument(entry, parseFile(entry.id, raw));
      }),
    );
    updates.push(...readBatch);
  }

  try {
    return withIndexDb(spec.dbPath, DOCUMENT_INDEX_SQL, SCHEMA_VERSION, (db) => {
      applyChanges(db, removedIds, updates);
      return db.prepare(READ_INDEX_SQL).all().map(rowToIndexRow);
    });
  } catch {
    return readAllFallback(entries, parseFile);
  }
}

/** 写入或更新单个文档的索引记录，避免同毫秒同字节修改时命中陈旧缓存。 */
export async function upsertDocumentIndexEntry(
  spec: DocumentCollectionSpec,
  filePath: string,
  entry: ParsedDocumentIndexInput,
  options?: IndexAccessOptions,
): Promise<void> {
  if (options?.readonly) return;
  try {
    const st = await fs.stat(filePath);
    const update = prepareDocument(
      {
        fileName: path.basename(filePath),
        stamp: [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(":"),
        size: st.size,
      },
      entry,
    );
    withIndexDb(spec.dbPath, DOCUMENT_INDEX_SQL, SCHEMA_VERSION, (db) =>
      applyChanges(db, [], [update]),
    );
  } catch {
    // 只读工作区等场景允许跳过索引写入
  }
}

/** 从文档索引中移除已删除或重命名的条目。 */
export async function removeDocumentIndexEntries(
  spec: DocumentCollectionSpec,
  ids: readonly string[],
  options?: IndexAccessOptions,
): Promise<void> {
  if (options?.readonly || ids.length === 0) return;
  try {
    withIndexDb(spec.dbPath, DOCUMENT_INDEX_SQL, SCHEMA_VERSION, (db) => applyChanges(db, ids, []));
  } catch {
    // best-effort index cleanup
  }
}

/**
 * 利用 FTS5 检索可能包含任意查询词的文档 id（按 BM25 相关性排序，可选限制 position < beforePosition）；
 * 若查询含单字或索引不可用则返回 null 以便回退全量扫描。
 */
export async function searchDocumentIndex(
  spec: DocumentCollectionSpec,
  terms: readonly string[],
  limit: number,
  parseFile: DocumentParser,
  options?: IndexAccessOptions & { beforePosition?: number; indexAlreadySynced?: boolean },
): Promise<string[] | null> {
  if (options?.readonly) return null;
  const ftsQuery = buildCjkFtsQuery(terms);
  if (!ftsQuery) return null;
  if (!options?.indexAlreadySynced) await syncDocumentIndex(spec, parseFile);
  try {
    const beforePosition = options?.beforePosition;
    const capped = Math.max(1, Math.floor(limit));
    return withIndexDb(spec.dbPath, DOCUMENT_INDEX_SQL, SCHEMA_VERSION, (db) => {
      const rows =
        typeof beforePosition === "number" && Number.isFinite(beforePosition)
          ? db
              .prepare(
                `SELECT m.id AS id
                 FROM docs_fts f
                 JOIN doc_meta m ON m.doc_key = f.rowid
                 WHERE docs_fts MATCH ? AND m.position < ?
                 ORDER BY bm25(docs_fts) ASC, m.position ASC, m.id ASC
                 LIMIT ?`,
              )
              .all(ftsQuery, beforePosition, capped)
          : db
              .prepare(
                `SELECT m.id AS id
                 FROM docs_fts f
                 JOIN doc_meta m ON m.doc_key = f.rowid
                 WHERE docs_fts MATCH ?
                 ORDER BY bm25(docs_fts) ASC, m.position ASC, m.id ASC
                 LIMIT ?`,
              )
              .all(ftsQuery, capped);
      return rows.map((row) => strCol(row, "id"));
    });
  } catch {
    return null;
  }
}
