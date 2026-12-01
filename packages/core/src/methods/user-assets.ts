import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { atomicWrite } from "../fs/atomic.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { resolveInsideAsync, resolveResourcePathAsync } from "../fs/sandbox.js";
import { obj, opt, record, str } from "../schema/parse.js";
import { invalidateProfileCache, type ProfileRoots } from "./profiles.js";

export interface UserAssetInfo {
  mode: string;
  id: string;
  name: string;
  files: string[];
  dir: string;
}

const ALLOWED_ASSET_EXT = [".md", ".json"] as const;
const ProfileMetaSchema = obj({ name: opt(str()) }, { strict: false });
const ProfileRecordSchema = record((v: unknown) => v);

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    /[\\/:*?"<>|]/.test(trimmed) ||
    hasControlChars(trimmed)
  ) {
    throw new AppError("input.invalid", `Invalid ${label}: ${value}`, { label, value });
  }
  return trimmed;
}

function assertAllowedAssetFile(fileName: string): string {
  const clean = assertSafeSegment(fileName, "asset filename");
  const matchedExt = ALLOWED_ASSET_EXT.find((ext) => clean.endsWith(ext));
  if (!matchedExt || clean.length === matchedExt.length) {
    throw new AppError("input.invalid", `Unsupported method asset extension: ${fileName}`, {
      fileName,
    });
  }
  return clean;
}

async function readProfileInfo(dir: string, mode: string, id: string): Promise<UserAssetInfo> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  let name = id;

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!ALLOWED_ASSET_EXT.some((ext) => entry.name.endsWith(ext))) continue;
    files.push(entry.name);
    if (entry.name === "profile.json") {
      const full = path.join(dir, entry.name);
      const raw = await readTextIfExists(full);
      if (raw) {
        try {
          const meta = ProfileMetaSchema(JSON.parse(raw), full);
          if (meta.name) name = meta.name;
        } catch {
          throw new AppError("storage.format_unsupported", `无法解析方案元数据：${full}`, {
            file: full,
          });
        }
      }
    }
  }

  files.sort();
  return { mode, id, name, files, dir };
}

export async function listUserProfiles(userDir: string, mode?: string): Promise<UserAssetInfo[]> {
  const modes: string[] = [];
  if (mode) {
    modes.push(assertSafeSegment(mode, "mode"));
  } else {
    const entries = await fs.readdir(userDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) modes.push(entry.name);
    }
  }

  const results: UserAssetInfo[] = [];
  for (const m of modes.sort()) {
    const modeDir = await resolveResourcePathAsync(userDir, m).catch(() => undefined);
    if (!modeDir) continue;
    const entries = await fs.readdir(modeDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      try {
        const profileDir = await resolveInsideAsync(modeDir, entry.name);
        results.push(await readProfileInfo(profileDir, m, entry.name));
      } catch {
        // 单个损坏或非法方案目录不阻断其余可用方案列出
      }
    }
  }
  return results;
}

export async function readUserAssetFile(
  userDir: string,
  mode: string,
  profileId: string,
  fileName: string,
): Promise<string | undefined> {
  const safeMode = assertSafeSegment(mode, "mode");
  const safeId = assertSafeSegment(profileId, "profileId");
  const safeFile = assertAllowedAssetFile(fileName);
  const target = await resolveResourcePathAsync(userDir, safeMode, safeId, safeFile);
  return readTextIfExists(target);
}

export async function saveUserAssetFile(
  userDir: string,
  mode: string,
  profileId: string,
  fileName: string,
  content: string,
): Promise<string> {
  const safeMode = assertSafeSegment(mode, "mode");
  const safeId = assertSafeSegment(profileId, "profileId");
  const safeFile = assertAllowedAssetFile(fileName);
  const target = await resolveResourcePathAsync(userDir, safeMode, safeId, safeFile);
  await atomicWrite(target, content);
  invalidateProfileCache();
  return target;
}

export async function deleteUserAssetFile(
  userDir: string,
  mode: string,
  profileId: string,
  fileName: string,
): Promise<boolean> {
  const safeMode = assertSafeSegment(mode, "mode");
  const safeId = assertSafeSegment(profileId, "profileId");
  const safeFile = assertAllowedAssetFile(fileName);
  const target = await resolveResourcePathAsync(userDir, safeMode, safeId, safeFile);
  try {
    await fs.rm(target);
    invalidateProfileCache();
    return true;
  } catch (err) {
    if (isEnoent(err)) return false;
    throw classify(err);
  }
}

export async function forkBuiltinProfile(
  roots: ProfileRoots,
  mode: string,
  sourceId: string,
  targetId: string,
  name?: string,
): Promise<UserAssetInfo> {
  if (!roots.userDir) {
    throw new AppError("input.invalid", "userDir is required to fork a profile", {
      mode,
      sourceId,
    });
  }
  const safeMode = assertSafeSegment(mode, "mode");
  const safeSource = assertSafeSegment(sourceId, "sourceId");
  const safeTarget = assertSafeSegment(targetId, "targetId");

  const srcDir = await resolveResourcePathAsync(roots.builtinDir, safeSource);
  const stat = await fs.stat(srcDir).catch(() => undefined);
  if (!stat?.isDirectory()) {
    throw new AppError("input.not_found", `Builtin profile not found: ${safeSource}`, {
      mode: safeMode,
      sourceId: safeSource,
    });
  }

  const destDir = await resolveResourcePathAsync(roots.userDir, safeMode, safeTarget);
  const existing = await fs.stat(destDir).catch(() => undefined);
  if (existing) {
    throw new AppError("storage.conflict", `目标方案已存在：${safeTarget}`, {
      mode: safeMode,
      targetId: safeTarget,
    });
  }

  try {
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    let hasProfileJson = false;

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!ALLOWED_ASSET_EXT.some((ext) => entry.name.endsWith(ext))) continue;
      const srcFile = path.join(srcDir, entry.name);
      let content = await fs.readFile(srcFile, "utf8");
      if (entry.name === "profile.json") {
        hasProfileJson = true;
        let meta: Record<string, unknown>;
        try {
          meta = ProfileRecordSchema(JSON.parse(content), srcFile);
        } catch {
          throw new AppError("storage.format_unsupported", `无法解析方案元数据：${srcFile}`, {
            file: srcFile,
          });
        }
        content = `${JSON.stringify({ ...meta, id: safeTarget, ...(name ? { name } : {}) }, null, 2)}\n`;
      }
      await atomicWrite(path.join(destDir, entry.name), content);
    }

    if (!hasProfileJson) {
      await atomicWrite(
        path.join(destDir, "profile.json"),
        `${JSON.stringify({ id: safeTarget, ...(name ? { name } : {}) }, null, 2)}\n`,
      );
    }
    invalidateProfileCache();
    return await readProfileInfo(destDir, safeMode, safeTarget);
  } catch (err) {
    await fs.rm(destDir, { recursive: true, force: true }).catch(() => undefined);
    throw classify(err);
  }
}
