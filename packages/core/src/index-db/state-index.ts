import fs from "node:fs/promises";
import path from "node:path";
import { numCol, optStrCol, strCol, withIndexDb, type SqlRow } from "./sqlite-helpers.js";

export interface IndexedRunMeta {
  id: string;
  targetDir: string;
  mode: string;
  targetPath: string;
  subId?: string;
  kind: string;
  state: string;
  chapterId?: string;
  reason?: string;
  stages: string[];
  usageJson: string;
  errorJson?: string;
  created: string;
  updated: string;
  filePath: string;
  mtimeMs: number;
  size: number;
}

export interface IndexedSessionMeta {
  id: string;
  targetDir: string;
  title: string;
  updated: string;
  userMessages: number;
  filePath: string;
  mtimeMs: number;
  size: number;
}

const SCHEMA_VERSION = "1";
const STATE_INDEX_SQL = `
  DROP TABLE IF EXISTS runs_meta;
  DROP TABLE IF EXISTS sessions_meta;
  CREATE TABLE runs_meta (
    id TEXT PRIMARY KEY,
    target_dir TEXT NOT NULL,
    mode TEXT NOT NULL,
    target_path TEXT NOT NULL,
    sub_id TEXT,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    chapter_id TEXT,
    reason TEXT,
    stages_json TEXT NOT NULL,
    usage_json TEXT NOT NULL,
    error_json TEXT,
    created TEXT NOT NULL,
    updated TEXT NOT NULL,
    file_path TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL
  );
  CREATE INDEX idx_runs_target ON runs_meta (target_dir, created DESC, id DESC);
  CREATE INDEX idx_runs_state ON runs_meta (state);
  CREATE TABLE sessions_meta (
    id TEXT PRIMARY KEY,
    target_dir TEXT NOT NULL,
    title TEXT NOT NULL,
    updated TEXT NOT NULL,
    user_messages INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL
  );
  CREATE INDEX idx_sessions_target ON sessions_meta (target_dir, updated DESC);
`;

const STAT_BATCH = 64;
const PARSE_BATCH = 32;

const RUNS_UPSERT_SQL = `INSERT OR REPLACE INTO runs_meta
  (id, target_dir, mode, target_path, sub_id, kind, state, chapter_id, reason,
   stages_json, usage_json, error_json, created, updated, file_path, mtime_ms, size)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const SESSIONS_UPSERT_SQL = `INSERT OR REPLACE INTO sessions_meta
  (id, target_dir, title, updated, user_messages, file_path, mtime_ms, size)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

function bindRunMeta(
  stmt: { run(...args: Array<string | number | null>): unknown },
  item: IndexedRunMeta,
): void {
  stmt.run(
    item.id,
    item.targetDir,
    item.mode,
    item.targetPath,
    item.subId ?? null,
    item.kind,
    item.state,
    item.chapterId ?? null,
    item.reason ?? null,
    JSON.stringify(item.stages),
    item.usageJson,
    item.errorJson ?? null,
    item.created,
    item.updated,
    item.filePath,
    item.mtimeMs,
    item.size,
  );
}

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
  );
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function rowToRunMeta(row: SqlRow): IndexedRunMeta {
  const subId = optStrCol(row, "sub_id");
  const chapterId = optStrCol(row, "chapter_id");
  const reason = optStrCol(row, "reason");
  const errorJson = optStrCol(row, "error_json");
  return {
    id: strCol(row, "id"),
    targetDir: strCol(row, "target_dir"),
    mode: strCol(row, "mode"),
    targetPath: strCol(row, "target_path"),
    ...(subId !== undefined ? { subId } : {}),
    kind: strCol(row, "kind"),
    state: strCol(row, "state"),
    ...(chapterId !== undefined ? { chapterId } : {}),
    ...(reason !== undefined ? { reason } : {}),
    stages: parseStringArray(strCol(row, "stages_json")),
    usageJson: strCol(row, "usage_json"),
    ...(errorJson !== undefined ? { errorJson } : {}),
    created: strCol(row, "created"),
    updated: strCol(row, "updated"),
    filePath: strCol(row, "file_path"),
    mtimeMs: numCol(row, "mtime_ms"),
    size: numCol(row, "size"),
  };
}

function rowToSessionMeta(row: SqlRow): IndexedSessionMeta {
  return {
    id: strCol(row, "id"),
    targetDir: strCol(row, "target_dir"),
    title: strCol(row, "title"),
    updated: strCol(row, "updated"),
    userMessages: numCol(row, "user_messages"),
    filePath: strCol(row, "file_path"),
    mtimeMs: numCol(row, "mtime_ms"),
    size: numCol(row, "size"),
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

async function syncSingleRunDir(
  dbPath: string,
  dir: string,
  parseFile: (file: string, mtimeMs: number, size: number) => Promise<IndexedRunMeta | undefined>,
): Promise<IndexedRunMeta[]> {
  const entries = await statJsonFiles(dir);
  const existing = new Map<string, { mtimeMs: number; size: number }>();
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    const rows = db
      .prepare("SELECT id, mtime_ms, size FROM runs_meta WHERE target_dir = ?")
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

  const parsed: IndexedRunMeta[] = [];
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
        const del = db.prepare("DELETE FROM runs_meta WHERE id = ?");
        for (const id of removedIds) del.run(id);
        const ins = db.prepare(RUNS_UPSERT_SQL);
        for (const item of parsed) bindRunMeta(ins, item);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    const rows = db
      .prepare("SELECT * FROM runs_meta WHERE target_dir = ? ORDER BY created DESC, id DESC")
      .all(dir);
    return rows.map(rowToRunMeta);
  });
}

export async function syncRunsInDir(
  dbPath: string,
  dir: string,
  parseFile: (file: string, mtimeMs: number, size: number) => Promise<IndexedRunMeta | undefined>,
): Promise<IndexedRunMeta[]> {
  return syncSingleRunDir(dbPath, dir, parseFile);
}

export async function syncAllRunsAndFindRunning(
  dbPath: string,
  runsRoot: string,
  parseFile: (file: string, mtimeMs: number, size: number) => Promise<IndexedRunMeta | undefined>,
): Promise<IndexedRunMeta[]> {
  const dirs = (await fs.readdir(runsRoot, { withFileTypes: true }).catch(() => [])).filter((d) =>
    d.isDirectory(),
  );
  const activeDirs = dirs.map((d) => path.join(runsRoot, d.name));
  const activeSet = new Set(activeDirs);
  const existingDirs: string[] = [];
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    const rows = db.prepare("SELECT DISTINCT target_dir FROM runs_meta").all();
    for (const row of rows) existingDirs.push(strCol(row, "target_dir"));
    const vanished = existingDirs.filter((d) => !activeSet.has(d));
    if (vanished.length > 0) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const del = db.prepare("DELETE FROM runs_meta WHERE target_dir = ?");
        for (const d of vanished) del.run(d);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
  });
  for (const dir of activeDirs) {
    await syncSingleRunDir(dbPath, dir, parseFile);
  }
  return withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    const rows = db
      .prepare("SELECT * FROM runs_meta WHERE state = 'running' ORDER BY created DESC, id DESC")
      .all();
    return rows.map(rowToRunMeta);
  });
}

export function upsertRunMeta(dbPath: string, item: IndexedRunMeta): void {
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    bindRunMeta(db.prepare(RUNS_UPSERT_SQL), item);
  });
}

export function deleteRunMeta(dbPath: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  withIndexDb(dbPath, STATE_INDEX_SQL, SCHEMA_VERSION, (db) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const del = db.prepare("DELETE FROM runs_meta WHERE id = ?");
      for (const id of ids) del.run(id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  });
}

const SESSION_IGNORED = new Set(["current.json"]);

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
        const del = db.prepare("DELETE FROM sessions_meta WHERE id = ?");
        for (const id of removedIds) del.run(id);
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
