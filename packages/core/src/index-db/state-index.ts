import fs from "node:fs/promises";
import path from "node:path";
import { numCol, strCol, withIndexDb, type SqlRow } from "./sqlite-helpers.js";

export interface IndexedSessionMeta {
  id: string;
  targetDir: string;
  title: string;
  updated: string;
  userMessages: number;
  filePath: string;
  mtimeMs: number;
  size: number;
  kind?: string;
  scopeRef?: string;
  archived?: boolean;
}

const SCHEMA_VERSION = "4";
const STATE_INDEX_SQL = `
  DROP TABLE IF EXISTS runs_meta;
  DROP TABLE IF EXISTS sessions_meta;
  CREATE TABLE sessions_meta (
    id TEXT NOT NULL,
    target_dir TEXT NOT NULL,
    title TEXT NOT NULL,
    updated TEXT NOT NULL,
    user_messages INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT '',
    scope_ref TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (target_dir, id)
  );
  CREATE INDEX idx_sessions_target ON sessions_meta (target_dir, updated DESC);
`;

const STAT_BATCH = 64;
const PARSE_BATCH = 32;
const SESSION_IGNORED = new Set(["current.json"]);

const SESSIONS_UPSERT_SQL = `INSERT INTO sessions_meta
  (id, target_dir, title, updated, user_messages, file_path, mtime_ms, size, kind, scope_ref, archived)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(target_dir, id) DO UPDATE SET
    title = excluded.title,
    updated = excluded.updated,
    user_messages = excluded.user_messages,
    file_path = excluded.file_path,
    mtime_ms = excluded.mtime_ms,
    size = excluded.size,
    kind = excluded.kind,
    scope_ref = excluded.scope_ref,
    archived = excluded.archived
  WHERE excluded.mtime_ms >= sessions_meta.mtime_ms`;

function bindSessionMeta(
  stmt: { run(...args: Array<string | number | null>): unknown },
  item: IndexedSessionMeta,
): void {
  stmt.run(
    item.id,
    item.targetDir,
    item.title,
    item.updated,
    item.userMessages,
    item.filePath,
    item.mtimeMs,
    item.size,
    item.kind ?? "",
    item.scopeRef ?? "",
    item.archived ? 1 : 0,
  );
}

function rowToSessionMeta(row: SqlRow): IndexedSessionMeta {
  const kind = strCol(row, "kind");
  const scopeRef = strCol(row, "scope_ref");
  const archived = numCol(row, "archived") === 1;
  return {
    id: strCol(row, "id"),
    targetDir: strCol(row, "target_dir"),
    title: strCol(row, "title"),
    updated: strCol(row, "updated"),
    userMessages: numCol(row, "user_messages"),
    filePath: strCol(row, "file_path"),
    mtimeMs: numCol(row, "mtime_ms"),
    size: numCol(row, "size"),
    ...(kind ? { kind } : {}),
    ...(scopeRef ? { scopeRef } : {}),
    ...(archived ? { archived: true } : {}),
  };
}

interface StatItem {
  id: string;
  filePath: string;
  mtimeMs: number;
  size: number;
}

async function statJsonFiles(dir: string, ignoreNames?: Set<string>): Promise<StatItem[]> {
  const names = (await fs.readdir(dir).catch(() => [])).filter(
    (name) => name.endsWith(".json") && !ignoreNames?.has(name),
  );
  const out: StatItem[] = [];
  for (let i = 0; i < names.length; i += STAT_BATCH) {
    const batch = names.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      batch.map(async (name): Promise<StatItem | undefined> => {
        const filePath = path.join(dir, name);
        const st = await fs.stat(filePath).catch(() => undefined);
        if (!st || !st.isFile()) return undefined;
        return { id: name.slice(0, -5), filePath, mtimeMs: st.mtimeMs, size: st.size };
      }),
    );
    for (const item of stats) {
      if (item) out.push(item);
    }
  }
  return out;
}

export async function syncSessionsInDir(
  dbPath: string,
  dir: string,
  parseFile: (
    file: string,
    mtimeMs: number,
    size: number,
  ) => Promise<IndexedSessionMeta | undefined>,
): Promise<IndexedSessionMeta[]> {
  const entries = await statJsonFiles(dir, SESSION_IGNORED);
  const existing = new Map<string, { mtimeMs: number; size: number }>();
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    const rows = db
      .prepare("SELECT id, mtime_ms, size FROM sessions_meta WHERE target_dir = ?")
      .all(dir);
    for (const row of rows) {
      existing.set(strCol(row, "id"), {
        mtimeMs: numCol(row, "mtime_ms"),
        size: numCol(row, "size"),
      });
    }
  });

  const presentIds = new Set(entries.map((e) => e.id));
  const removedIds = [...existing.keys()].filter((id) => !presentIds.has(id));
  const dirty = entries.filter((entry) => {
    const prev = existing.get(entry.id);
    return !prev || prev.mtimeMs !== entry.mtimeMs || prev.size !== entry.size;
  });

  const parsed: IndexedSessionMeta[] = [];
  for (let i = 0; i < dirty.length; i += PARSE_BATCH) {
    const batch = dirty.slice(i, i + PARSE_BATCH);
    const items = await Promise.all(
      batch.map((entry) => parseFile(entry.filePath, entry.mtimeMs, entry.size)),
    );
    for (const item of items) {
      if (item) parsed.push(item);
    }
  }

  return withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    if (removedIds.length > 0 || parsed.length > 0) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const del = db.prepare("DELETE FROM sessions_meta WHERE target_dir = ? AND id = ?");
        for (const id of removedIds) del.run(dir, id);
        const ins = db.prepare(SESSIONS_UPSERT_SQL);
        for (const item of parsed) bindSessionMeta(ins, item);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    const rows = db
      .prepare("SELECT * FROM sessions_meta WHERE target_dir = ? ORDER BY updated DESC")
      .all(dir);
    return rows.map(rowToSessionMeta);
  });
}

export function upsertSessionMeta(dbPath: string, item: IndexedSessionMeta): void {
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    bindSessionMeta(db.prepare(SESSIONS_UPSERT_SQL), item);
  });
}

export function deleteSessionMeta(dbPath: string, targetDir: string, id: string): void {
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    db.prepare("DELETE FROM sessions_meta WHERE target_dir = ? AND id = ?").run(targetDir, id);
  });
}
