import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const POOL_SYMBOL = Symbol.for("zhizhang.indexDbPool");

export function closeAllPooledDbs() {
  const pool = globalThis[POOL_SYMBOL];
  if (!(pool instanceof Map)) return;
  for (const [key, entry] of [...pool.entries()]) {
    if (entry?.timer) clearTimeout(entry.timer);
    pool.delete(key);
    try {
      entry?.db?.close();
    } catch {
      // ignore close errors during test teardown
    }
  }
}

/** 在临时目录中执行测试回调，确保结束后自动释放可能开启的 SQLite 句柄并清理目录。 */
export async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    closeAllPooledDbs();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
}
