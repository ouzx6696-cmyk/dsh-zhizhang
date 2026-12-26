import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent, isPathInside, resolveInsideAsync, sha256 } from "@zhizhang/core/fs";
import { decodeTextBytes, isValidResourceSegment } from "@zhizhang/core/text";

export interface SkillImportOptions {
  chapterStatus?: "drafted" | "final";
  supplementDir?: string;
  /** 导入时用户为副本指定的作品名称；缺省沿用书库标题。 */
  workTitle?: string;
}
export interface SkillExportOptions {
  includeDrafts?: boolean;
  supplement?: boolean;
}
export interface SkillExchangeReport {
  fingerprint: string;
  title: string;
  files: { path: string; encoding: string; bytes: number }[];
  chapters: { id: string; title: string; status: string; path: string }[];
  chapterCount: number;
  publishedChapter: number;
  mappings: string[];
  losses: string[];
  warnings: string[];
  blockingReasons: string[];
  verified: boolean;
  workId?: string;
  workPath?: string;
  targetDir?: string;
  supplementDir?: string;
}
export function report(): SkillExchangeReport {
  return {
    fingerprint: "",
    title: "",
    files: [],
    chapters: [],
    chapterCount: 0,
    publishedChapter: 0,
    mappings: [],
    losses: [],
    warnings: [],
    blockingReasons: [],
    verified: false,
  };
}
export type Files = Map<string, Buffer>;
export const bytes = (text: string) => Buffer.from(text, "utf8");
export const json = (value: unknown) => bytes(JSON.stringify(value, null, 2));
export function invalid(reason: string): never {
  throw new AppError("input.invalid", reason);
}
export function checkRelative(name: string) {
  if (!name.split("/").every(isValidResourceSegment)) invalid(`非法相对路径 ${name}`);
  return name;
}
export async function rootDir(dir: string) {
  if (!path.isAbsolute(dir)) invalid("交换目录必须是绝对路径");
  const abs = path.resolve(dir);
  const root = path.parse(abs).root;
  if (abs !== root) await resolveInsideAsync(root, path.relative(root, abs));
  if (!(await fs.lstat(abs)).isDirectory()) invalid("请选择作品目录");
  return abs;
}
export function digest(files: Files, ...context: unknown[]) {
  return sha256(
    JSON.stringify([
      context,
      [...files.keys()].sort().map((name) => [name, sha256(files.get(name) ?? Buffer.alloc(0))]),
    ]),
  );
}
export function confirm(r: SkillExchangeReport, fingerprint: string) {
  if (r.blockingReasons.length) invalid(r.blockingReasons.join("；"));
  if (!fingerprint || r.fingerprint !== fingerprint)
    throw new AppError("storage.conflict", "源文件或选项已变化，请重新预演");
}
export function describe(files: Files, r: SkillExchangeReport, prefix = "") {
  for (const [name, data] of files) {
    const { encoding } = decodeTextBytes(data);
    r.files.push({ path: prefix + name, encoding, bytes: data.length });
  }
}
// Each preview is an immutable in-memory snapshot. Only selected text files enter it.
export async function snapshot(
  dir: string,
  select: (name: string, directory: boolean) => boolean,
): Promise<Files> {
  const root = await rootDir(dir);
  const files: Files = new Map();
  let size = 0,
    count = 0;
  async function walk(folder: string) {
    const seen = new Set<string>();
    for (const entry of (await fs.readdir(path.join(root, folder), { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      const name = folder + entry.name;
      const key = entry.name.normalize("NFC").toLowerCase();
      if (seen.has(key)) invalid(`文件名大小写冲突 ${name}`);
      seen.add(key);
      if (entry.isSymbolicLink()) invalid(`不允许符号链接 ${name}`);
      if (!select(name, entry.isDirectory())) continue;
      checkRelative(name);
      if (++count > 30000 || name.split("/").length > 16) invalid("目录层级或文件数量超限");
      const file = await resolveInsideAsync(root, name);
      if (entry.isDirectory()) {
        await walk(name + "/");
        continue;
      }
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink > 1) invalid(`拒绝链接或特殊文件 ${name}`);
      size += stat.size;
      if (size > 200 * 1024 * 1024) invalid("交换内容超过 200 MB");
      const data = await fs.readFile(file);
      if (data.length !== stat.size) invalid(`读取时文件发生变化 ${name}`);
      files.set(name, data);
    }
  }
  await walk("");
  return files;
}
async function assertNew(dir: string) {
  if (!path.isAbsolute(dir) || !isValidResourceSegment(path.basename(dir)))
    invalid("应指定新目录的绝对路径");
  await rootDir(path.dirname(dir));
  if (
    await fs.lstat(dir).catch((e) => {
      if (!isEnoent(e)) throw e;
    })
  )
    invalid(`目标已存在，拒绝覆盖 ${dir}`);
}
export async function deliver(
  sourceRoots: string[],
  outputs: {
    dir: string;
    files: Files;
    folders: string[];
    verify: (dir: string) => Promise<void>;
  }[],
) {
  const staged: { tmp: string; dir: string }[] = [];
  const published: { tmp: string; dir: string }[] = [];
  for (const { dir } of outputs) {
    await assertNew(dir);
    if (sourceRoots.some((root) => isPathInside(root, dir))) invalid("目标不能位于源目录内");
  }
  try {
    for (const { dir, files, folders, verify } of outputs) {
      const tmp = await fs.mkdtemp(path.join(path.dirname(dir), ".exchange-"));
      staged.push({ tmp, dir });
      for (const name of folders)
        await fs.mkdir(path.join(tmp, checkRelative(name)), { recursive: true });
      for (const [name, data] of files) {
        const file = await resolveInsideAsync(tmp, checkRelative(name));
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, data, { flag: "wx" });
        if (!(await fs.readFile(file)).equals(data)) invalid(`读回内容不一致 ${name}`);
      }
      await verify(tmp);
    }
    for (const item of staged) {
      await assertNew(item.dir);
      await fs.rename(item.tmp, item.dir);
      published.push(item);
    }
  } catch (error) {
    for (const item of published.reverse()) await fs.rename(item.dir, item.tmp);
    throw error;
  } finally {
    for (const { tmp, dir } of staged) {
      if (
        path.dirname(tmp) === path.dirname(path.resolve(dir)) &&
        path.basename(tmp).startsWith(".exchange-")
      )
        await fs.rm(tmp, { force: true, recursive: true });
    }
  }
}
