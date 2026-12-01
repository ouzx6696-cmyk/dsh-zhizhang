/**
 * profiles.* 命令：方法方案的查询、切换、复制、编辑与删除。
 * 内置方案只读（随包 profiles/<mode>/<id>），作者方案在状态目录 profiles/<mode>/<id>。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, readTextIfExists } from "@zhizhang/core/fs";
import {
  deleteUserAssetFile,
  forkBuiltinProfile,
  invalidateProfileCache,
  listUserProfiles,
  loadProfile,
  readUserAssetFile,
  saveUserAssetFile,
  validateStageMapJson,
} from "@zhizhang/core/methods";
import type { Mode } from "../shared/views.js";
import type { CommandGroup, CommandHandler } from "./commands-shared.js";

export interface ProfileDirs {
  builtin(mode: Mode): string;
  userDir: string;
}

interface ProfileMeta {
  name?: string;
  base?: string;
  extends?: string;
  note?: string;
}

function safeSegment(value: string, label: string): string {
  if (!value || value === "." || value === ".." || /[\\/]/.test(value)) {
    throw new AppError("input.invalid", `${label} 无效：${value}`, { field: label });
  }
  return value;
}

async function readMeta(dir: string): Promise<ProfileMeta> {
  const raw = await readTextIfExists(path.join(dir, "profile.json"));
  if (raw === undefined) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return {};
    const pick = (key: string) => (key in data ? Reflect.get(data, key) : undefined);
    const name = pick("name");
    const base = pick("base");
    const extendsId = pick("extends");
    const note = pick("note");
    return {
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof base === "string" ? { base } : {}),
      ...(typeof extendsId === "string" ? { extends: extendsId } : {}),
      ...(typeof note === "string" ? { note } : {}),
    };
  } catch {
    throw new AppError("storage.format_unsupported", `方案描述无法解析：${dir}`, { dir });
  }
}

async function builtinIds(dirs: ProfileDirs, m: Mode): Promise<string[]> {
  const entries = await fs.readdir(dirs.builtin(m), { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

export async function readActiveProfile(dirs: ProfileDirs, m: Mode): Promise<string> {
  const raw = await readTextIfExists(path.join(dirs.userDir, m, "active.json"));
  if (raw === undefined) return "default";
  try {
    const id: unknown = JSON.parse(raw).profile;
    return typeof id === "string" ? id : "default";
  } catch {
    return "default";
  }
}

const activeProfile = readActiveProfile;

/** 解析方案所在目录：作者方案优先，其次内置。 */
async function locate(
  dirs: ProfileDirs,
  m: Mode,
  id: string,
): Promise<{ dir: string; builtin: boolean }> {
  safeSegment(id, "profile");
  const user = path.join(dirs.userDir, m, id);
  if ((await fs.stat(user).catch(() => undefined))?.isDirectory())
    return { dir: user, builtin: false };
  const builtin = path.join(dirs.builtin(m), id);
  if ((await fs.stat(builtin).catch(() => undefined))?.isDirectory())
    return { dir: builtin, builtin: true };
  throw new AppError("input.not_found", `未找到方法方案：${id}`, { profile: id });
}

async function requireUserProfile(dirs: ProfileDirs, m: Mode, id: string): Promise<string> {
  const found = await locate(dirs, m, id);
  if (found.builtin)
    throw new AppError("gate.denied", "内置方案不能直接修改，请先复制为自己的方案", {
      profile: id,
    });
  return found.dir;
}

async function writeMeta(dir: string, meta: ProfileMeta & { id: string }): Promise<void> {
  await atomicWrite(path.join(dir, "profile.json"), `${JSON.stringify(meta, null, 2)}\n`);
}

async function readProfileFilesMap(dir: string): Promise<Map<string, string>> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(md|json)$/.test(entry.name) || entry.name === "profile.json") {
      continue;
    }
    const text = await fs.readFile(path.join(dir, entry.name), "utf8").catch(() => undefined);
    if (text !== undefined) out.set(entry.name, text);
  }
  return out;
}

async function resolveInheritanceChain(
  dirs: ProfileDirs,
  m: Mode,
  meta: ProfileMeta,
  startId: string,
): Promise<Map<string, string>> {
  const inherited = new Map<string, string>();
  const chain: Map<string, string>[] = [];
  const visited = new Set<string>([startId]);
  let cursor = meta.extends ?? (meta.base && meta.base !== startId ? meta.base : undefined);
  while (cursor && !visited.has(cursor) && chain.length < 4) {
    visited.add(cursor);
    const parent = await locate(dirs, m, cursor).catch(() => undefined);
    if (!parent) break;
    chain.push(await readProfileFilesMap(parent.dir));
    const parentMeta = await readMeta(parent.dir);
    cursor =
      parentMeta.extends ??
      (parentMeta.base && parentMeta.base !== cursor ? parentMeta.base : undefined);
  }
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    for (const [name, content] of chain[i]) inherited.set(name, content);
  }
  return inherited;
}

export const PROFILE_HANDLERS: { [K in CommandGroup<"profiles">]: CommandHandler<K> } = {
  async "profiles.list"(input, ctx) {
    const dirs = ctx.profiles;
    const profiles = [];
    for (const id of await builtinIds(dirs, input.mode)) {
      const meta = await readMeta(path.join(dirs.builtin(input.mode), id));
      profiles.push({
        id,
        name: meta.name ?? id,
        builtin: true,
        ...(meta.extends ? { extends: meta.extends } : {}),
        ...(meta.note ? { note: meta.note } : {}),
      });
    }
    for (const info of await listUserProfiles(dirs.userDir, input.mode)) {
      const meta = await readMeta(info.dir);
      profiles.push({
        id: info.id,
        name: info.name,
        builtin: false,
        ...(meta.base ? { base: meta.base } : {}),
        ...(meta.extends ? { extends: meta.extends } : {}),
        ...(meta.note ? { note: meta.note } : {}),
      });
    }
    return { mode: input.mode, active: await activeProfile(dirs, input.mode), profiles };
  },

  async "profiles.detail"(input, ctx) {
    const dirs = ctx.profiles;
    const id = input.profile ?? (await activeProfile(dirs, input.mode));
    const found = await locate(dirs, input.mode, id);
    const meta = await readMeta(found.dir);
    const [ownFiles, inheritedFiles] = await Promise.all([
      readProfileFilesMap(found.dir),
      resolveInheritanceChain(dirs, input.mode, meta, id),
    ]);
    const names = new Set([...inheritedFiles.keys(), ...ownFiles.keys()]);
    const files = [...names].sort().map((fileName) => {
      const own = ownFiles.get(fileName);
      const inherited = inheritedFiles.get(fileName);
      const text = own ?? inherited ?? "";
      return {
        id: fileName,
        size: text.length,
        ...(found.builtin ? {} : { modified: own !== undefined && own !== inherited }),
      };
    });
    return { id, name: meta.name ?? id, files };
  },

  async "profiles.method"(input, ctx) {
    const dirs = ctx.profiles;
    const id = input.profile ?? (await activeProfile(dirs, input.mode));
    const found = await locate(dirs, input.mode, id);
    const meta = await readMeta(found.dir);
    const file = safeSegment(input.id, "id");
    const ownText = found.builtin
      ? await readTextIfExists(path.join(found.dir, file))
      : await readUserAssetFile(dirs.userDir, input.mode, id, file);
    const inheritedFiles =
      ownText === undefined || !found.builtin
        ? await resolveInheritanceChain(dirs, input.mode, meta, id)
        : undefined;
    const original = inheritedFiles?.get(file);
    const text = ownText ?? original;
    if (text === undefined)
      throw new AppError("input.not_found", `方案中没有文件：${file}`, { id: file });
    if (found.builtin || ownText === undefined)
      return { method: { id: file, text, from: "builtin" } };
    return {
      method: { id: file, text, from: "user" },
      ...(original !== undefined && original !== text ? { base_text: original } : {}),
    };
  },

  async "profiles.use"(input, ctx) {
    const dirs = ctx.profiles;
    await locate(dirs, input.mode, input.profile);
    await atomicWrite(
      path.join(dirs.userDir, input.mode, "active.json"),
      JSON.stringify({ profile: input.profile }),
    );
    invalidateProfileCache();
    return { profile: input.profile };
  },

  async "profiles.create"(input, ctx) {
    const dirs = ctx.profiles;
    const base = input.base ?? "default";
    const builtin = await locate(dirs, input.mode, base);
    if (!builtin.builtin)
      throw new AppError("input.invalid", "只能以内置方案为底复制", { field: "base" });
    const id = `p-${ctx.clock.now().toString(36)}`;
    const name = input.name ?? `${base} 副本`;
    let targetDir: string;
    let baseMeta: Record<string, unknown> = {};
    if (input.overlay) {
      targetDir = path.join(dirs.userDir, input.mode, id);
      await fs.mkdir(targetDir, { recursive: true });
      baseMeta = { extends: base };
    } else {
      const info = await forkBuiltinProfile(
        { builtinDir: dirs.builtin(input.mode), userDir: dirs.userDir },
        input.mode,
        base,
        id,
        name,
      );
      targetDir = info.dir;
      const rawMeta = await readTextIfExists(path.join(targetDir, "profile.json"));
      if (rawMeta) {
        try {
          const parsed: unknown = JSON.parse(rawMeta);
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            baseMeta = Object.fromEntries(Object.entries(parsed));
          }
        } catch {
          // ignore invalid metadata
        }
      }
    }
    await atomicWrite(
      path.join(targetDir, "profile.json"),
      `${JSON.stringify(
        { ...baseMeta, id, name, base, ...(input.note ? { note: input.note } : {}) },
        null,
        2,
      )}\n`,
    );
    for (const file of input.files ?? []) {
      await saveUserAssetFile(dirs.userDir, input.mode, id, safeSegment(file.id, "id"), file.text);
    }
    invalidateProfileCache();
    return { profile: id };
  },

  async "profiles.save"(input, ctx) {
    const dirs = ctx.profiles;
    await requireUserProfile(dirs, input.mode, input.profile);
    if (input.id === "profile.json")
      throw new AppError("input.invalid", "方案描述请用重命名修改", { field: "id" });
    const file = safeSegment(input.id, "id");
    if (file === "stage-map.json") {
      const merged = await loadProfile(input.mode, input.profile, {
        builtinDir: dirs.builtin(input.mode),
        userDir: dirs.userDir,
      });
      const check = validateStageMapJson(input.text, { ...merged.files, [file]: input.text });
      if (!check.ok) {
        throw new AppError("input.invalid", check.problems.join("；"), { field: "text" });
      }
    }
    await saveUserAssetFile(dirs.userDir, input.mode, input.profile, file, input.text);
    invalidateProfileCache();
    return { saved: true };
  },

  async "profiles.reset"(input, ctx) {
    const dirs = ctx.profiles;
    const dir = await requireUserProfile(dirs, input.mode, input.profile);
    const meta = await readMeta(dir);
    const file = safeSegment(input.id, "id");
    if (meta.extends) {
      const reset = await deleteUserAssetFile(dirs.userDir, input.mode, input.profile, file);
      invalidateProfileCache();
      return { reset };
    }
    const inherited = await resolveInheritanceChain(dirs, input.mode, meta, input.profile);
    const original = inherited.get(file);
    if (original === undefined) {
      const reset = await deleteUserAssetFile(dirs.userDir, input.mode, input.profile, file);
      invalidateProfileCache();
      return { reset };
    }
    await saveUserAssetFile(dirs.userDir, input.mode, input.profile, file, original);
    invalidateProfileCache();
    return { reset: true };
  },

  async "profiles.rename"(input, ctx) {
    const dirs = ctx.profiles;
    const dir = await requireUserProfile(dirs, input.mode, input.profile);
    const meta = await readMeta(dir);
    await writeMeta(dir, {
      ...meta,
      id: input.profile,
      name: input.name,
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
    invalidateProfileCache();
    return { profile: input.profile };
  },

  async "profiles.delete"(input, ctx) {
    const dirs = ctx.profiles;
    if (!input.confirm)
      throw new AppError("gate.denied", "删除方案需要作者确认", { field: "confirm" });
    const dir = await requireUserProfile(dirs, input.mode, input.profile);
    await fs.rm(dir, { recursive: true, force: true });
    if ((await activeProfile(dirs, input.mode)) === input.profile) {
      await atomicWrite(
        path.join(dirs.userDir, input.mode, "active.json"),
        JSON.stringify({ profile: "default" }),
      );
    }
    invalidateProfileCache();
    return { deleted: true };
  },
};
