import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { AppError, isAppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { isEnoent } from "./read.js";
import { hasControlChars, isValidResourceSegment, isWindowsReservedName } from "../text/safety.js";

/** 规范化路径比较键：Windows 大小写不敏感路径统一转小写。 */
export function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 纯路径包含判断：默认允许 child === parent；strict=true 时要求严格位于 parent 子树内。 */
export function isPathInside(parent: string, child: string, opts?: { strict?: boolean }): boolean {
  const rel = path.relative(normalizePathKey(parent), normalizePathKey(child));
  if (!rel) return !opts?.strict;
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** 异步多根边界校验（含逐级符号链接检查）。 */
export async function isPathInsideAnyRootAsync(
  filePath: string,
  roots: readonly string[],
  opts?: { canonicalize?: (p: string) => Promise<string> },
): Promise<boolean> {
  const resolved = opts?.canonicalize ? await opts.canonicalize(filePath) : path.resolve(filePath);
  for (const root of roots) {
    const base = opts?.canonicalize ? await opts.canonicalize(root) : path.resolve(root);
    const rel = path.relative(base, resolved);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      continue;
    }
    try {
      await resolveInsideAsync(base, rel);
      return true;
    } catch (error) {
      // 暂时的文件系统读取故障不是路径冲突，调用方应保留原记录供重试。
      if (!isAppError(error, "input.invalid")) throw error;
    }
  }
  return false;
}

function validateResourceSegments(segments: readonly string[]): string {
  for (const segment of segments) {
    if (!isValidResourceSegment(segment)) {
      throw new AppError("input.invalid", `Invalid resource name: ${segment}`);
    }
  }
  return segments.join("/");
}

function validateInsidePaths(
  root: string,
  rel: string,
): {
  base: string;
  target: string;
  segments: string[];
} {
  if (!rel || path.isAbsolute(rel)) {
    throw new AppError("input.invalid", `Path must be relative: ${rel}`, { rel });
  }
  const base = path.resolve(root);
  const target = path.resolve(base, rel);
  const relBack = path.relative(base, target);
  if (relBack === ".." || relBack.startsWith(`..${path.sep}`) || path.isAbsolute(relBack)) {
    throw new AppError("input.invalid", `Path escapes root: ${rel}`, { rel });
  }
  for (const seg of rel.split(/[\\/]+/)) {
    if (!seg) continue;
    if (/[:*?"<>|]/.test(seg) || hasControlChars(seg) || isWindowsReservedName(seg)) {
      throw new AppError("input.invalid", `Reserved filename segment: ${seg}`, { seg });
    }
  }
  return { base, target, segments: relBack.split(path.sep).filter(Boolean) };
}

export function resolveResourcePath(root: string, ...segments: string[]): string {
  return resolveInside(root, validateResourceSegments(segments));
}

export async function resolveResourcePathAsync(
  root: string,
  ...segments: string[]
): Promise<string> {
  return resolveInsideAsync(root, validateResourceSegments(segments));
}

export function resolveInside(root: string, rel: string): string {
  const { base, target, segments } = validateInsidePaths(root, rel);
  let cur = base;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    const stat = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      throw new AppError("input.invalid", `Symlink not allowed inside root: ${cur}`, { cur });
    }
  }
  return target;
}

export async function resolveInsideAsync(root: string, rel: string): Promise<string> {
  const { base, target, segments } = validateInsidePaths(root, rel);
  let cur = base;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    const stat = await fsp.lstat(cur).catch((error) => {
      if (isEnoent(error)) return undefined;
      throw classify(error);
    });
    if (stat?.isSymbolicLink()) {
      throw new AppError("input.invalid", `Symlink not allowed inside root: ${cur}`, { cur });
    }
  }
  return target;
}
