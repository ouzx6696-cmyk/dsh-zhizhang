import fs from "node:fs/promises";
import path from "node:path";
import {
  atomicWrite,
  isEnoent,
  readTextIfExists,
  resolveResourcePathAsync,
} from "@zhizhang/core/fs";

export async function copyDirIfExists(srcDir: string, dstDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(srcDir);
  } catch (err) {
    if (isEnoent(err)) return;
    throw err;
  }
  await fs.mkdir(dstDir, { recursive: true });
  for (const entry of entries) {
    const src = path.join(srcDir, entry);
    const dst = path.join(dstDir, entry);
    const st = await fs.stat(src).catch(() => undefined);
    if (st?.isDirectory()) {
      await copyDirIfExists(src, dst);
    } else if (st?.isFile()) {
      await fs.copyFile(src, dst);
    }
  }
}

export async function backupMergeExtras(
  workPath: string,
  backupDir: string,
  chapterIds: readonly string[],
): Promise<void> {
  const refRaw = await readTextIfExists(path.join(workPath, "plan", "references.json"));
  if (refRaw !== undefined) {
    await atomicWrite(path.join(backupDir, "plan", "references.json"), refRaw);
  }
  for (const id of chapterIds) {
    const src = await resolveResourcePathAsync(workPath, "candidates", id);
    await copyDirIfExists(src, path.join(backupDir, "candidates", id));
  }
}

/**
 * 幂等重建合章后的候选稿目录：
 * 以不可变备份快照 backupDir/candidates 为单一来源，先清空全部受影响章节（含重叠重排目标与历史临时目录），
 * 再按 renumbered 映射从备份复制，确保中途任意位置中断后重试都不会误删已迁移候选稿。
 */
export async function remapCandidateDirs(
  workPath: string,
  backupDir: string,
  removedIds: readonly string[],
  renumbered: ReadonlyArray<{ from: string; to: string }>,
): Promise<void> {
  const affected = new Set<string>(removedIds);
  for (const item of renumbered) {
    affected.add(item.from);
    affected.add(item.to);
  }
  const candidatesRoot = path.join(workPath, "candidates");
  for (const entry of await fs.readdir(candidatesRoot).catch(() => [])) {
    if (entry.startsWith(".merge-tmp-")) {
      await fs.rm(path.join(candidatesRoot, entry), { recursive: true, force: true });
    }
  }
  for (const id of affected) {
    const dir = await resolveResourcePathAsync(workPath, "candidates", id);
    await fs.rm(dir, { recursive: true, force: true });
  }
  for (const item of renumbered) {
    const src = path.join(backupDir, "candidates", item.from);
    const dst = await resolveResourcePathAsync(workPath, "candidates", item.to);
    await copyDirIfExists(src, dst);
  }
}
