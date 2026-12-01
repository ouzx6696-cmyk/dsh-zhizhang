import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { sha256 } from "../fs/hash.js";
import { resolveResourcePathAsync } from "../fs/sandbox.js";
import { arr, int, obj, opt, record, str, type Parser } from "../schema/parse.js";
import type { Profile, StageMap, StageTakeRule } from "./stage-map.js";

export interface ProfileRoots {
  builtinDir: string;
  userDir?: string;
}

const WhenValueSchema: Parser<string | readonly string[]> = (v, p = "$") => {
  if (typeof v === "string") return v;
  return arr(str())(v, p);
};

const StageTakeRuleSchema: Parser<StageTakeRule> = obj({
  file: str({ min: 1 }),
  sections: opt(arr(str())),
  maxChars: opt(int({ min: 1 })),
  when: opt(record(WhenValueSchema)),
});

const StageMapSchema: Parser<StageMap> = record(obj({ take: arr(StageTakeRuleSchema) }));
const ProfileMetaSchema = obj({ name: opt(str()) }, { strict: false });

const MAX_PROFILE_CACHE = 32;
const profileCache = new Map<string, { sig: string; profile: Profile }>();

export function invalidateProfileCache(): void {
  profileCache.clear();
}

function parseProfileJson<T>(
  content: string,
  parser: (v: unknown, p?: string) => T,
  file: string,
): T {
  try {
    return parser(JSON.parse(content), file);
  } catch {
    throw new AppError("storage.format_unsupported", `无法解析方法方案文件：${file}`, { file });
  }
}

function isProfileAsset(name: string): boolean {
  return name === "stage-map.json" || name === "profile.json" || name.endsWith(".md");
}

function rememberProfile(key: string, sig: string, profile: Profile): void {
  if (profileCache.has(key)) profileCache.delete(key);
  profileCache.set(key, { sig, profile });
  if (profileCache.size > MAX_PROFILE_CACHE) {
    const oldest = profileCache.keys().next().value;
    if (oldest !== undefined) profileCache.delete(oldest);
  }
}

function cloneProfile(profile: Profile): Profile {
  return structuredClone(profile);
}

export async function loadProfile(mode: string, id: string, roots: ProfileRoots): Promise<Profile> {
  const candidates: string[] = [];
  if (roots.userDir) {
    candidates.push(await resolveResourcePathAsync(roots.userDir, mode, id));
  }
  candidates.push(await resolveResourcePathAsync(roots.builtinDir, id));

  let dir: string | undefined;
  for (const c of candidates) {
    const stat = await fs.stat(c).catch(() => undefined);
    if (stat?.isDirectory()) {
      dir = c;
      break;
    }
  }
  if (!dir) {
    throw new AppError("input.not_found", `Profile not found: ${mode}/${id}`, { mode, id });
  }

  let dirEntries;
  try {
    dirEntries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    throw classify(err);
  }

  const entries = dirEntries
    .filter((entry) => entry.isFile() && isProfileAsset(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const sigParts = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      const st = await fs.stat(full).catch(() => undefined);
      return `${entry.name}:${st?.size ?? -1}:${st?.mtimeMs ?? -1}`;
    }),
  );
  const sig = sigParts.join("|");
  const resolvedDir = path.resolve(dir);
  const normDir = process.platform === "win32" ? resolvedDir.toLowerCase() : resolvedDir;
  const cacheKey = `${mode}\0${id}\0${normDir}`;
  const cached = profileCache.get(cacheKey);
  if (cached && cached.sig === sig) {
    rememberProfile(cacheKey, sig, cached.profile);
    return cloneProfile(cached.profile);
  }

  let loaded;
  try {
    loaded = await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(dir, entry.name);
        const content = await fs.readFile(full, "utf8");
        return { name: entry.name, full, content };
      }),
    );
  } catch (err) {
    throw classify(err);
  }

  const files: Record<string, string> = {};
  let stageMap: StageMap = {};
  let name = id;

  for (const item of loaded) {
    if (item.name === "stage-map.json") {
      stageMap = parseProfileJson(item.content, StageMapSchema, item.full);
    } else if (item.name === "profile.json") {
      const meta = parseProfileJson(item.content, ProfileMetaSchema, item.full);
      if (meta.name) name = meta.name;
    } else {
      files[item.name] = item.content;
    }
  }

  const hash = sha256(JSON.stringify({ files, stageMap }));
  const profile: Profile = { id, name, mode, files, stageMap, hash };
  rememberProfile(cacheKey, sig, profile);
  return cloneProfile(profile);
}
