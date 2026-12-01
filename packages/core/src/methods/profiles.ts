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

interface RawStageSpec {
  take?: StageTakeRule[];
  append?: StageTakeRule[];
}
type RawStageMap = Record<string, RawStageSpec>;

const RawStageSpecSchema: Parser<RawStageSpec> = (v, p = "$") => {
  const parsed = obj({
    take: opt(arr(StageTakeRuleSchema)),
    append: opt(arr(StageTakeRuleSchema)),
  })(v, p);
  if (parsed.take === undefined && parsed.append === undefined) {
    throw new AppError("storage.format_unsupported", `${p}: expected take or append array`, {
      path: p,
    });
  }
  return parsed;
};

const StageMapSchema: Parser<RawStageMap> = record(RawStageSpecSchema);
const ProfileMetaSchema = obj(
  { name: opt(str()), extends: opt(str({ min: 1 })) },
  { strict: false },
);

const MAX_PROFILE_CACHE = 32;
const MAX_EXTENDS_DEPTH = 4;
const profileCache = new Map<string, { sig: string; extendsId?: string; profile: Profile }>();

export function invalidateProfileCache(): void {
  profileCache.clear();
}

function collectMarkdownHeadings(markdown: string): Set<string> {
  const headings = new Set<string>();
  let fenceChar: "`" | "~" | undefined;
  let fenceLen = 0;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker.startsWith("~") ? "~" : "`";
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = undefined;
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) headings.add(match[1].trim());
  }
  return headings;
}

/** 校验 stage-map.json 格式以及所引用的方法文件与二级标题切片是否完整存在。 */
export function validateStageMapJson(
  raw: string,
  availableFiles: Record<string, string>,
): { ok: true } | { ok: false; problems: string[] } {
  let stageMap: RawStageMap;
  try {
    stageMap = StageMapSchema(JSON.parse(raw), "stage-map.json");
  } catch {
    return { ok: false, problems: ["stage-map.json 格式不合法或缺少必需的 take/append 数组"] };
  }
  const problems: string[] = [];
  for (const [stage, spec] of Object.entries(stageMap)) {
    const rules = [...(spec.take ?? []), ...(spec.append ?? [])];
    for (const rule of rules) {
      const md = Object.hasOwn(availableFiles, rule.file) ? availableFiles[rule.file] : undefined;
      if (md === undefined) {
        problems.push(`阶段 ${stage} 引用的文件不存在：${rule.file}`);
        continue;
      }
      if (rule.sections && rule.sections.length > 0) {
        const headings = collectMarkdownHeadings(md);
        for (const sec of rule.sections) {
          if (!headings.has(sec)) {
            problems.push(`阶段 ${stage} 引用的标题不存在：${rule.file}#${sec}`);
          }
        }
      }
    }
  }
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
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

function rememberProfile(key: string, sig: string, profile: Profile, extendsId?: string): void {
  if (profileCache.has(key)) profileCache.delete(key);
  profileCache.set(key, { sig, extendsId, profile });
  if (profileCache.size > MAX_PROFILE_CACHE) {
    const oldest = profileCache.keys().next().value;
    if (oldest !== undefined) profileCache.delete(oldest);
  }
}

function cloneProfile(profile: Profile): Profile {
  return structuredClone(profile);
}

async function loadProfileInternal(
  mode: string,
  id: string,
  roots: ProfileRoots,
  visited: Set<string>,
): Promise<Profile> {
  if (visited.has(id) || visited.size >= MAX_EXTENDS_DEPTH) {
    throw new AppError("storage.format_unsupported", `方法方案继承存在循环或过深：${id}`, {
      mode,
      id,
    });
  }
  const nextVisited = new Set(visited);
  nextVisited.add(id);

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
  const localSig = sigParts.join("|");
  const resolvedDir = path.resolve(dir);
  const normDir = process.platform === "win32" ? resolvedDir.toLowerCase() : resolvedDir;
  const cacheKey = `${mode}\0${id}\0${normDir}`;
  const cached = profileCache.get(cacheKey);
  if (cached) {
    const expectedSig = cached.extendsId
      ? `${localSig}|parent:${(await loadProfileInternal(mode, cached.extendsId, roots, nextVisited)).hash}`
      : localSig;
    if (cached.sig === expectedSig) {
      rememberProfile(cacheKey, expectedSig, cached.profile, cached.extendsId);
      return cloneProfile(cached.profile);
    }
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

  const ownFiles: Record<string, string> = {};
  let ownStageMap: RawStageMap = {};
  let name = id;
  let extendsId: string | undefined;

  for (const item of loaded) {
    if (item.name === "stage-map.json") {
      ownStageMap = parseProfileJson(item.content, StageMapSchema, item.full);
    } else if (item.name === "profile.json") {
      const meta = parseProfileJson(item.content, ProfileMetaSchema, item.full);
      if (meta.name) name = meta.name;
      if (meta.extends) extendsId = meta.extends;
    } else {
      ownFiles[item.name] = item.content;
    }
  }

  const parent = extendsId
    ? await loadProfileInternal(mode, extendsId, roots, nextVisited)
    : undefined;
  const files: Record<string, string> = parent ? { ...parent.files, ...ownFiles } : ownFiles;
  const stageMap: StageMap = parent ? { ...parent.stageMap } : {};
  for (const [stage, spec] of Object.entries(ownStageMap)) {
    const baseTake = spec.take ?? parent?.stageMap[stage]?.take ?? [];
    const extra = spec.append ?? [];
    stageMap[stage] = { take: [...baseTake, ...extra] };
  }
  const fullSig = parent ? `${localSig}|parent:${parent.hash}` : localSig;
  const hash = sha256(JSON.stringify({ files, stageMap }));
  const profile: Profile = { id, name, mode, files, stageMap, hash };
  rememberProfile(cacheKey, fullSig, profile, extendsId);
  return cloneProfile(profile);
}

export async function loadProfile(mode: string, id: string, roots: ProfileRoots): Promise<Profile> {
  return loadProfileInternal(mode, id, roots, new Set());
}
