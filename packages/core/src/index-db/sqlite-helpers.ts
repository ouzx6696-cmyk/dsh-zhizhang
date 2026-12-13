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

declare global {
  var __zhizhangIndexDbPool: Map<string, PooledHandle> | undefined;
}

/**
 * 温连接空闲回收池：
 * - 连续操作复用同一 WAL 句柄（省去反复 open / PRAGMA / schema check 开销）；
 * - 空闲超过 IDLE_EVICT_MS 自动关闭释放句柄（.unref() 不阻塞进程退出）；
 * - 工作区切换、应用退出或临时目录清理前调用 closeIndexDb / closeAllIndexDbs 立即释放 Windows 文件锁。
 */
const handlePool: Map<string, PooledHandle> = (globalThis.__zhizhangIndexDbPool ??= new Map());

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

export interface IndexDbOptions {
  /** 损坏恢复策略：可重建侧车用 "rebuild"（删库重建）；持久真源库用 "quarantine"（改名隔离保留取证副本）。 */
  onCorrupt?: "rebuild" | "quarantine";
  /** SQLite 刷盘级别：可重建侧车默认 "NORMAL"，持久状态库建议 "FULL"。 */
  synchronous?: "NORMAL" | "FULL";
}

function handleCorruptDbFiles(dbPath: string, mode: "rebuild" | "quarantine"): void {
  const stamp = Date.now();
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = `${dbPath}${suffix}`;
    if (!fs.existsSync(file)) continue;
    try {
      if (mode === "quarantine") {
        fs.renameSync(file, `${dbPath}.corrupt.${stamp}${suffix}`);
      } else {
        fs.rmSync(file, { force: true });
      }
    } catch {
      // Windows 瞬时句柄占用或竞态时忽略，后续打开将返回明确存储错误
    }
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

/** Keep file I/O outside this synchronous transaction; never mask the original error on rollback. */
export function withWriteTransaction(db: DatabaseSync, write: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    write();
    db.exec("COMMIT");
  } catch (error) {
    // 兼容未暴露 isTransaction 属性的旧版运行时：仅明确为 false 时跳过 ROLLBACK。
    if (db.isTransaction !== false) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* preserve the original SQLite error */
      }
    }
    throw error;
  }
}

function openAndPrepare(
  dbPath: string,
  initSql: string,
  schemaVersion: string,
  synchronous: "NORMAL" | "FULL",
): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    // 必须先设 busy_timeout 再切 WAL，避免并发冷启动在 WAL 协商期以 0ms 超时触发 SQLITE_BUSY
    db.exec(
      `PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = ${synchronous};`,
    );
    withWriteTransaction(db, () => {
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
    });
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
 * 在温连接池上执行 SQLite 回调：同路径直接复用句柄，库损坏时按策略删库重建或隔离保留。
 */
export function withIndexDb<T>(
  dbPath: string,
  initSql: string,
  schemaVersion: string,
  fn: (db: DatabaseSync) => T,
  options?: IndexDbOptions,
): T {
  const onCorrupt = options?.onCorrupt ?? "rebuild";
  const synchronous = options?.synchronous ?? "NORMAL";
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
          handleCorruptDbFiles(dbPath, onCorrupt);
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
      const db = openAndPrepare(dbPath, initSql, schemaVersion, synchronous);
      entry = { db, dbPath, depth: 1, schemaVersion };
      handlePool.set(key, entry);
      const result = fn(db);
      entry.depth = 0;
      scheduleEvict(key, entry);
      return result;
    } catch (err) {
      if (entry) closeEntry(key, entry);
      if (attempt === 0 && isCorruptSqliteError(err)) {
        handleCorruptDbFiles(dbPath, onCorrupt);
        continue;
      }
      throw err;
    }
  }
  throw new AppError("storage.io", `索引数据库在重试后仍无法打开：${dbPath}`, { dbPath });
}
