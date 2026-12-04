import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { AppError } from "../errors/app-error.js";
import { normalizePathKey } from "../fs/sandbox.js";

export type SqlRow = Record<string, SQLOutputValue>;

/** 同路径重入复用池：嵌套或批量查询复用同一已打开的 SQLite 句柄，最外层退出时立即关闭，避免 Windows 文件锁泄漏。 */
const activeHandles = new Map<string, { db: DatabaseSync; depth: number; schemaVersion: string }>();

function isCorruptSqliteError(err: unknown): boolean {
  const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code = typeof err === "object" && err !== null ? Reflect.get(err, "errcode") : undefined;
  if (code === 11 || code === 26) return true;
  return (
    message.includes("sqlite_corrupt") ||
    message.includes("sqlite_notadb") ||
    message.includes("malformed") ||
    message.includes("not a database") ||
    message.includes("file is not a database")
  );
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

export function strCol(row: SqlRow, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function optStrCol(row: SqlRow, key: string): string | undefined {
  const value = row[key];
  return typeof value === "string" ? value : undefined;
}

export function numCol(row: SqlRow, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

function openAndPrepare(dbPath: string, initSql: string, schemaVersion: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    db.exec("CREATE TABLE IF NOT EXISTS meta_info (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
    const row = db.prepare("SELECT value FROM meta_info WHERE key = ?").get("schema_version");
    const existing = row ? optStrCol(row, "value") : undefined;
    if (existing !== schemaVersion) {
      db.exec(initSql);
      db.prepare("INSERT OR REPLACE INTO meta_info (key, value) VALUES (?, ?)").run(
        "schema_version",
        schemaVersion,
      );
    }
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore close errors during rollback
    }
    throw err;
  }
}

/**
 * 打开并执行一次短期 SQLite 事务：同路径重入直接复用已打开句柄，最外层退出时立即关闭句柄，
 * 避免 Windows 文件锁泄漏；若库损坏则自动删库重建一次。
 */
export function withIndexDb<T>(
  dbPath: string,
  initSql: string,
  schemaVersion: string,
  fn: (db: DatabaseSync) => T,
): T {
  const key = normalizePathKey(dbPath);
  const reused = activeHandles.get(key);
  if (reused && reused.schemaVersion === schemaVersion) {
    reused.depth += 1;
    try {
      return fn(reused.db);
    } finally {
      reused.depth -= 1;
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let db: DatabaseSync | undefined;
    try {
      db = openAndPrepare(dbPath, initSql, schemaVersion);
      activeHandles.set(key, { db, depth: 1, schemaVersion });
      return fn(db);
    } catch (err) {
      activeHandles.delete(key);
      if (db) {
        try {
          db.close();
        } catch {
          // ignore close errors before retry
        }
        db = undefined;
      }
      if (attempt === 0 && isCorruptSqliteError(err)) {
        removeDbFiles(dbPath);
        continue;
      }
      throw err;
    } finally {
      const entry = activeHandles.get(key);
      if (entry && entry.db === db) {
        activeHandles.delete(key);
      }
      if (db) {
        try {
          db.close();
        } catch {
          // ignore close error
        }
      }
    }
  }
  throw new AppError("storage.io", `索引数据库在重试后仍无法打开：${dbPath}`, { dbPath });
}
