import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** 在临时目录中执行测试回调，确保结束后自动清理。 */
export async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
}
