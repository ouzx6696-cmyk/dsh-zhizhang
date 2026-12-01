import fs from "node:fs/promises";
import path from "node:path";
import {
  atomicWrite,
  isEnoent,
  readTextIfExists,
  resolveResourcePathAsync,
} from "@zhizhang/core/fs";

async function copyDirIfExists(srcDir: string, dstDir: string): Promise<void> {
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
 * 清理被合并掉的章节候选目录，并在重排章号时用两阶段安全重命名迁移后续章节候选目录。
 */
export async function remapCandidateDirs(
  workPath: string,
  removedIds: readonly string[],
  renumbered: ReadonlyArray<{ from: string; to: string }>,
): Promise<void> {
  for (const id of removedIds) {
    const dir = await resolveResourcePathAsync(workPath, "candidates", id);
    await fs.rm(dir, { recursive: true, force: true });
  }
  if (renumbered.length === 0) return;

  const staged: Array<{ tmp: string; dst: string }> = [];
  for (let i = 0; i < renumbered.length; i++) {
    const item = renumbered[i];
    const src = await resolveResourcePathAsync(workPath, "candidates", item.from);
    const exists = await fs.stat(src).catch(() => undefined);
    if (!exists?.isDirectory()) continue;
    const tmp = await resolveResourcePathAsync(
      workPath,
      "candidates",
      `.merge-tmp-${i}-${item.to}`,
    );
    const dst = await resolveResourcePathAsync(workPath, "candidates", item.to);
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rename(src, tmp);
    staged.push({ tmp, dst });
  }
  for (const entry of staged) {
    await fs.rm(entry.dst, { recursive: true, force: true });
    await fs.rename(entry.tmp, entry.dst);
  }
}
