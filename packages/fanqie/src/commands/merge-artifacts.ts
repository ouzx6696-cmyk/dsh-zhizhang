import { AppError } from "@zhizhang/core/errors";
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
    if (!(await fs.lstat(srcDir)).isDirectory()) throw new AppError("storage.io", "候选稿目录异常");
    entries = await fs.readdir(srcDir);
  } catch (err) {
    if (isEnoent(err)) return;
    throw err;
  }
  await fs.mkdir(dstDir, { recursive: true });
  for (const entry of entries) {
    const src = path.join(srcDir, entry);
    const dst = path.join(dstDir, entry);
    const st = await fs.lstat(src);
    if (st?.isDirectory()) {
      await copyDirIfExists(src, dst);
    } else if (st?.isFile()) {
      await fs.copyFile(src, dst);
    } else throw new AppError("storage.io", "候选稿文件类型异常");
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

// 保留原始凭证和来源哈希，不能把旧的审读结果自动背书给新正文。
export async function prepareCandidateRemap(
  backupDir: string,
  renumbered: ReadonlyArray<{ from: string; to: string }>,
  idMap: ReadonlyMap<string, string>,
) {
  const root = path.join(backupDir, "next-candidates");
  await fs.mkdir(root);
  for (const { from, to } of renumbered) {
    const dst = await resolveResourcePathAsync(root, to);
    await copyDirIfExists(await resolveResourcePathAsync(backupDir, "candidates", from), dst);
    const entries = await fs.readdir(dst).catch((err) => {
      if (isEnoent(err)) return [];
      throw err;
    });
    for (const file of entries) {
      if (!file.endsWith(".meta.json")) continue;
      const target = await resolveResourcePathAsync(dst, file);
      const meta = JSON.parse(await fs.readFile(target, "utf8"));
      if (meta.chapterId !== undefined && meta.chapterId !== from)
        throw new AppError("storage.conflict", "候选章号与目录不一致");
      meta.chapterId = to;
      if (meta.derivedFrom && idMap.has(meta.derivedFrom.chapterId))
        meta.derivedFrom.chapterId = idMap.get(meta.derivedFrom.chapterId);
      await atomicWrite(target, JSON.stringify(meta, null, 2));
    }
  }
}

/**
 * 幂等重建合章后的候选稿目录：
 * 以不可变备份快照 backupDir/candidates 为单一来源，先清空全部受影响章节（含重叠重排目标），
 * 再按 renumbered 映射从备份复制，确保中途任意位置中断后重试都不会误删已迁移候选稿。
 */
export async function remapCandidateDirs(
  workPath: string,
  backupDir: string,
  removedIds: readonly string[],
  renumbered: ReadonlyArray<{ from: string; to: string }>,
  prepared = false,
): Promise<void> {
  const affected = new Set<string>(removedIds);
  for (const item of renumbered) {
    affected.add(item.from);
    affected.add(item.to);
  }
  for (const id of affected) {
    const dir = await resolveResourcePathAsync(workPath, "candidates", id);
    await fs.rm(dir, { recursive: true, force: true });
  }
  for (const item of renumbered) {
    const src = prepared
      ? path.join(backupDir, "next-candidates", item.to)
      : path.join(backupDir, "candidates", item.from);
    const dst = await resolveResourcePathAsync(workPath, "candidates", item.to);
    const stage = await fs.mkdtemp(path.join(backupDir, "move-"));
    const tmp = path.join(stage, "candidate");
    await copyDirIfExists(src, tmp);
    if ((await fs.readdir(stage)).length) await fs.rename(tmp, dst);
    await fs.rmdir(stage);
  }
}
