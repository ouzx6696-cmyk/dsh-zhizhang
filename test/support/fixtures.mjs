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

/** 创建带 standard root.json 的隔离测试工作区根目录。 */
export async function makeTempWorkspace(prefix = "zhizhang-ws-") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const metaDir = path.join(root, ".zhizhang");
  const fanqieRoot = path.join(root, "长篇");
  const toutiaoRoot = path.join(root, "头条");
  const libraryRoot = path.join(root, "拆书库");
  await Promise.all([
    fs.mkdir(metaDir, { recursive: true }),
    fs.mkdir(fanqieRoot, { recursive: true }),
    fs.mkdir(toutiaoRoot, { recursive: true }),
    fs.mkdir(libraryRoot, { recursive: true }),
  ]);
  await fs.writeFile(
    path.join(metaDir, "root.json"),
    JSON.stringify({ format: "zhizhang/3.0", created: "2026-01-01T00:00:00.000Z" }),
    "utf8",
  );
  return { root, fanqieRoot, toutiaoRoot, libraryRoot };
}
