import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { AppError } from "../errors/app-error.js";
import { normalizePathKey } from "../fs/sandbox.js";

export type SqlRow = Record<string, SQLOutputValue>;

const IDLE_EVICT_MS = 5_000;

interface PooledHandle {
  db: DatabaseSync;
  dbPath: string;
  depth: number;
  schemaVersion: string;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * 温连接空闲回收池：
 * - 连续操作复用同一 WAL 句柄（省去反复 open / PRAGMA / schema check 开销）；
 * - 空闲超过 IDLE_EVICT_MS 自动关闭释放句柄（.unref() 不阻塞进程退出）；
 * - 工作区切换、应用退出或临时目录清理前调用 closeIndexDb / closeAllIndexDbs 立即释放 Windows 文件锁。
 */
const POOL_SYMBOL = Symbol.for("zhizhang.indexDbPool");
const globalRecord = globalThis as Record<symbol, unknown>;
const handlePool: Map<string, PooledHandle> =
  globalRecord[POOL_SYMBOL] instanceof Map
    ? (globalRecord[POOL_SYMBOL] as Map<string, PooledHandle>)
    : (() => {
        const created = new Map<string, PooledHandle>();
        globalRecord[POOL_SYMBOL] = created;
        return created;
      })();

function closeEntry(key: string, entry: PooledHandle): void {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
  handlePool.delete(key);
  try {
    entry.db.close();
  } catch {
    // ignore close errors during eviction/shutdown
  }
}

function scheduleEvict(key: string, entry: PooledHandle): void {
  if (entry.timer) clearTimeout(entry.timer);
  const timer = setTimeout(() => {
    const cur = handlePool.get(key);
    if (cur === entry && cur.depth === 0) closeEntry(key, cur);
  }, IDLE_EVICT_MS);
  timer.unref?.();
  entry.timer = timer;
}

export function closeIndexDb(dbPath: string): void {
  const key = normalizePathKey(dbPath);
  const entry = handlePool.get(key);
  if (entry) closeEntry(key, entry);
}

export function closeAllIndexDbs(): void {
  for (const [key, entry] of [...handlePool.entries()]) {
    closeEntry(key, entry);
  }
}

process.once("exit", closeAllIndexDbs);

function isCorruptSqliteError(err: unknown): boolean {
  const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code =
    typeof err === "object" && err !== null && "errcode" in err ? err.errcode : undefined;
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
 * 在温连接池上执行 SQLite 回调：同路径直接复用句柄，库损坏时自动删库重建一次。
 */
export function withIndexDb<T>(
  dbPath: string,
  initSql: string,
  schemaVersion: string,
  fn: (db: DatabaseSync) => T,
): T {
  const key = normalizePathKey(dbPath);
  const existing = handlePool.get(key);
  if (existing && existing.schemaVersion === schemaVersion) {
    if (fs.existsSync(dbPath)) {
      if (existing.timer) {
        clearTimeout(existing.timer);
        existing.timer = undefined;
      }
      existing.depth += 1;
      try {
        return fn(existing.db);
      } catch (err) {
        if (isCorruptSqliteError(err)) {
          closeEntry(key, existing);
          removeDbFiles(dbPath);
          // 落入下方重建路径
        } else {
          throw err;
        }
      } finally {
        const cur = handlePool.get(key);
        if (cur === existing) {
          cur.depth = Math.max(0, cur.depth - 1);
          if (cur.depth === 0) scheduleEvict(key, cur);
        }
      }
    } else {
      closeEntry(key, existing);
    }
  } else if (existing) {
    closeEntry(key, existing);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    let entry: PooledHandle | undefined;
    try {
      const db = openAndPrepare(dbPath, initSql, schemaVersion);
      entry = { db, dbPath, depth: 1, schemaVersion };
      handlePool.set(key, entry);
      const result = fn(db);
      entry.depth = 0;
      scheduleEvict(key, entry);
      return result;
    } catch (err) {
      if (entry) closeEntry(key, entry);
      if (attempt === 0 && isCorruptSqliteError(err)) {
        removeDbFiles(dbPath);
        continue;
      }
      throw err;
    }
  }
  throw new AppError("storage.io", `索引数据库在重试后仍无法打开：${dbPath}`, { dbPath });
}
