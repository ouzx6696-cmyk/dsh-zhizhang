import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { sha256 } from "../fs/hash.js";
import { readTextIfExists } from "../fs/read.js";
import { normalizePathKey, resolveInsideAsync } from "../fs/sandbox.js";
import type { SubagentKind } from "../tool/roles.js";
import { parseSkillDocument } from "./frontmatter.js";
import { extractMarkdownSections, truncateAtBoundary } from "./markdown.js";

export interface SkillRoots {
  /** 当前模式内置技能包目录，例如 packages/<mode>/skills */
  builtinDir: string;
  /** 用户自定义技能目录，例如 ~/.zhizhang/skills（支持扁平放置与按 mode 分目录） */
  userDir?: string;
}

export interface SkillSummary {
  id: string;
  name: string;
  command: string;
  description: string;
  mode: string;
  when?: string;
  defaultSubagent?: SubagentKind;
  styleOverlay: boolean;
  references: string[];
  source: "builtin" | "user";
  dir: string;
}

export interface LoadedSkill extends SkillSummary {
  body: string;
  appliedStyle?: string;
  hash: string;
  omitted: string[];
}

export interface StylePackSummary {
  id: string;
  name: string;
  description: string;
  mode: string;
  source: "builtin" | "user";
  body: string;
  hash: string;
}

interface CacheEntry<T> {
  sig: string;
  value: T;
}

const MAX_SKILL_CACHE = 64;
const skillBodyCache = new Map<string, CacheEntry<{ body: string; hash: string }>>();
const skillListCache = new Map<string, CacheEntry<SkillSummary[]>>();

const cmpAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function invalidateSkillCache(): void {
  skillBodyCache.clear();
  skillListCache.clear();
}

async function scanRefsRecursive(refsDir: string, prefix = ""): Promise<string[]> {
  const entries = await fs.readdir(refsDir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const entry of [...entries].sort((a, b) => cmpAscii(a.name, b.name))) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await scanRefsRecursive(path.join(refsDir, entry.name), rel)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(rel);
    }
  }
  return out;
}

async function dirSignature(rootDir: string): Promise<string> {
  const st = await fs.stat(rootDir).catch(() => undefined);
  if (!st) return "missing";
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const parts = [`root:${st.mtimeMs}`];
  for (const e of [...entries].sort((a, b) => cmpAscii(a.name, b.name))) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name === "styles") continue;
    const skillSt = await fs.stat(path.join(rootDir, e.name, "SKILL.md")).catch(() => undefined);
    const refsSt = await fs.stat(path.join(rootDir, e.name, "references")).catch(() => undefined);
    parts.push(
      `${e.name}:${skillSt?.mtimeMs ?? -1}:${skillSt?.size ?? -1}:${refsSt?.mtimeMs ?? -1}`,
    );
  }
  return parts.join("|");
}

function rememberCache(key: string, sig: string, value: { body: string; hash: string }): void {
  if (skillBodyCache.has(key)) skillBodyCache.delete(key);
  skillBodyCache.set(key, { sig, value });
  if (skillBodyCache.size > MAX_SKILL_CACHE) {
    const oldest = skillBodyCache.keys().next().value;
    if (oldest !== undefined) skillBodyCache.delete(oldest);
  }
}

async function scanSkillRoot(
  rootDir: string,
  mode: string,
  source: "builtin" | "user",
  allowAnyMode: boolean,
): Promise<SkillSummary[]> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const out: SkillSummary[] = [];
  for (const entry of entries.sort((a, b) => cmpAscii(a.name, b.name))) {
    if (!entry.isDirectory() || entry.name === "styles" || entry.name.startsWith(".")) continue;
    const skillDir = path.join(rootDir, entry.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    const raw = await readTextIfExists(skillFile);
    if (raw === undefined) continue;
    try {
      const parsed = parseSkillDocument(raw, entry.name, allowAnyMode ? "any" : mode, skillFile);
      if (parsed.meta.mode !== "any" && parsed.meta.mode !== mode) continue;
      const refsDir = path.join(skillDir, "references");
      const diskRefs = (await scanRefsRecursive(refsDir)).sort(cmpAscii);
      const refs = parsed.meta.references.length > 0 ? parsed.meta.references : diskRefs;
      out.push({
        ...parsed.meta,
        references: refs,
        source,
        dir: skillDir,
      });
    } catch {
      // 跳过单个格式损坏的自定义技能，不阻断整个工作区加载
    }
  }
  return out;
}

/**
 * 列出当前模式可用的全部 Skill（Level 1 轻量索引）：
 * 扫描顺序：内置 skills/ → 用户根目录 ~/.zhizhang/skills/（兼容社区 SKILL.md）→ 用户模式目录 ~/.zhizhang/skills/<mode>/。
 * 同 id 时用户技能覆盖内置技能；最终严格按 UTF-16 码点字典序输出以保证 Tier 0 前缀跨平台稳定。
 */
export async function listSkills(mode: string, roots: SkillRoots): Promise<SkillSummary[]> {
  const userModeDir = roots.userDir ? path.join(roots.userDir, mode) : undefined;
  const cacheKey = `${mode}\0${normalizePathKey(roots.builtinDir)}\0${roots.userDir ? normalizePathKey(roots.userDir) : ""}`;
  const sigParts = [await dirSignature(roots.builtinDir)];
  if (roots.userDir) {
    sigParts.push(await dirSignature(roots.userDir));
    if (userModeDir) sigParts.push(await dirSignature(userModeDir));
  }
  const sig = sigParts.join("||");
  const hit = skillListCache.get(cacheKey);
  if (hit && hit.sig === sig) return hit.value;

  const byId = new Map<string, SkillSummary>();
  const builtin = await scanSkillRoot(roots.builtinDir, mode, "builtin", false);
  for (const s of builtin) byId.set(s.id, s);

  if (roots.userDir) {
    const userTop = await scanSkillRoot(roots.userDir, mode, "user", true);
    for (const s of userTop) byId.set(s.id, s);
    if (userModeDir) {
      const userMode = await scanSkillRoot(userModeDir, mode, "user", false);
      for (const s of userMode) byId.set(s.id, s);
    }
  }

  const list = [...byId.values()].sort((a, b) => cmpAscii(a.id, b.id));
  if (skillListCache.size >= 32) skillListCache.clear();
  skillListCache.set(cacheKey, { sig, value: list });
  return list;
}

function normalizeLookupKey(raw: string): string {
  return raw.trim().replace(/^\/+/, "").toLowerCase();
}

export async function listStylePacks(mode: string, roots: SkillRoots): Promise<StylePackSummary[]> {
  const byId = new Map<string, StylePackSummary>();
  const scanStyles = async (stylesDir: string, source: "builtin" | "user") => {
    const entries = await fs.readdir(stylesDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const full = path.join(stylesDir, entry.name);
      const raw = await readTextIfExists(full);
      if (raw === undefined) continue;
      const fallbackId = entry.name.slice(0, -3);
      try {
        const parsed = parseSkillDocument(raw, fallbackId, mode, full);
        if (parsed.meta.mode !== "any" && parsed.meta.mode !== mode) continue;
        byId.set(parsed.meta.id, {
          id: parsed.meta.id,
          name: parsed.meta.name,
          description: parsed.meta.description,
          mode,
          source,
          body: parsed.body,
          hash: sha256(parsed.body),
        });
      } catch {
        // 跳过损坏风格包
      }
    }
  };

  await scanStyles(path.join(roots.builtinDir, "styles"), "builtin");
  if (roots.userDir) {
    await scanStyles(path.join(roots.userDir, "styles"), "user");
    await scanStyles(path.join(roots.userDir, mode, "styles"), "user");
  }
  return [...byId.values()].sort((a, b) => cmpAscii(a.id, b.id));
}

export async function loadStylePack(
  mode: string,
  styleId: string,
  roots: SkillRoots,
): Promise<StylePackSummary | undefined> {
  const key = styleId.trim().toLowerCase();
  if (!key || key === "default") return undefined;
  const packs = await listStylePacks(mode, roots);
  return packs.find((p) => p.id.toLowerCase() === key);
}

/**
 * 按需加载 Skill 正文（Level 2 渐进披露）：
 * 若 Skill 声明 styleOverlay: true 且作品绑定风格包，自动追加风格包文风规范。
 */
export async function loadSkill(
  mode: string,
  idOrCommand: string,
  roots: SkillRoots,
  opts: { stylePack?: string; sections?: readonly string[]; maxChars?: number } = {},
): Promise<LoadedSkill> {
  const needle = normalizeLookupKey(idOrCommand);
  const all = await listSkills(mode, roots);
  const target = all.find(
    (s) => s.id.toLowerCase() === needle || s.command.toLowerCase() === needle,
  );
  if (!target) {
    throw new AppError("input.not_found", `未找到技能：${idOrCommand}`, {
      mode,
      skill: idOrCommand,
    });
  }

  const skillFile = path.join(target.dir, "SKILL.md");
  const st = await fs.stat(skillFile).catch(() => undefined);
  const sig = `${st?.size ?? -1}:${st?.mtimeMs ?? -1}`;
  const cacheKey = normalizePathKey(skillFile);
  let body: string;
  const hit = skillBodyCache.get(cacheKey);
  if (hit && hit.sig === sig) {
    body = hit.value.body;
  } else {
    const raw = await readTextIfExists(skillFile);
    if (raw === undefined) {
      throw new AppError("input.not_found", `技能文件不存在：${skillFile}`, { file: skillFile });
    }
    const parsed = parseSkillDocument(raw, target.id, mode, skillFile);
    body = parsed.body;
    rememberCache(cacheKey, sig, { body, hash: sha256(body) });
  }

  const omitted: string[] = [];
  if (opts.sections && opts.sections.length > 0) {
    const sliced = extractMarkdownSections(body, opts.sections);
    for (const m of sliced.missing) omitted.push(`SKILL.md#${m}`);
    body = sliced.text;
  }

  let appliedStyle: string | undefined;
  if (target.styleOverlay && opts.stylePack && opts.stylePack !== "default") {
    const pack = await loadStylePack(mode, opts.stylePack, roots);
    if (pack) {
      appliedStyle = pack.id;
      body = `${body}\n\n---\n\n## 当前生效垂直风格包：${pack.name}（${pack.id}）\n\n${pack.body}`;
    }
  }

  if (opts.maxChars !== undefined && body.length > opts.maxChars) {
    body = truncateAtBoundary(body, opts.maxChars);
    omitted.push("SKILL.md(truncated)");
  }

  return {
    ...target,
    body,
    ...(appliedStyle ? { appliedStyle } : {}),
    hash: sha256(body),
    omitted,
  };
}

/** Level 3：按需读取 Skill 附带的 references/ 参考素材或章节切片。 */
export async function readSkillReference(
  mode: string,
  idOrCommand: string,
  refFile: string,
  roots: SkillRoots,
  opts: { sections?: readonly string[]; maxChars?: number } = {},
): Promise<{ skillId: string; reference: string; text: string; hash: string; omitted: string[] }> {
  const needle = normalizeLookupKey(idOrCommand);
  const all = await listSkills(mode, roots);
  const target = all.find(
    (s) => s.id.toLowerCase() === needle || s.command.toLowerCase() === needle,
  );
  if (!target) {
    throw new AppError("input.not_found", `未找到技能：${idOrCommand}`, { skill: idOrCommand });
  }
  const strippedRef = refFile
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^references\/+/i, "");
  const cleanRef = strippedRef.endsWith(".md") ? strippedRef : `${strippedRef}.md`;
  const refsRoot = path.join(target.dir, "references");
  const resolved = await resolveInsideAsync(refsRoot, cleanRef);
  const raw = await readTextIfExists(resolved);
  if (raw === undefined) {
    throw new AppError("input.not_found", `技能参考文档不存在：${cleanRef}`, {
      skill: target.id,
      reference: cleanRef,
    });
  }
  const omitted: string[] = [];
  let text = raw.trim();
  if (opts.sections && opts.sections.length > 0) {
    const sliced = extractMarkdownSections(text, opts.sections);
    for (const m of sliced.missing) omitted.push(`${cleanRef}#${m}`);
    text = sliced.text;
  }
  if (opts.maxChars !== undefined && text.length > opts.maxChars) {
    text = truncateAtBoundary(text, opts.maxChars);
    omitted.push(`${cleanRef}(truncated)`);
  }
  return {
    skillId: target.id,
    reference: cleanRef,
    text,
    hash: sha256(text),
    omitted,
  };
}

function formatRefHint(refs: readonly string[]): string {
  if (refs.length === 0) return "";
  if (refs.length <= 8) return ` [参考:${refs.join(",")}]`;
  const compact: string[] = [];
  let corpusCount = 0;
  for (const r of refs) {
    if (
      r.startsWith("corpus-") &&
      r !== "corpus-common.md" &&
      r !== "corpus-benchmark.md" &&
      !r.startsWith("corpus-story-")
    ) {
      corpusCount += 1;
    } else {
      compact.push(r);
    }
  }
  if (corpusCount > 0) compact.push(`corpus-<垂类>.md×${corpusCount}`);
  return ` [参考:${compact.join(",")}]`;
}

/** 渲染 Tier 0 常驻 Level-1 Skill 目录索引（每条 ~30 tokens，字节顺序确定）。 */
export function renderSkillIndex(skills: readonly SkillSummary[]): string {
  if (skills.length === 0) return "";
  const lines = [
    "【可用技能目录（按需调用 skill_load 加载完整技法，勿凭记忆编造规则）】",
    ...skills.map((s) => {
      const subHint = s.defaultSubagent ? ` [推荐子代理:${s.defaultSubagent}]` : "";
      const refHint = formatRefHint(s.references);
      const whenHint = s.when ? ` 适用：${s.when}` : "";
      return `- /${s.command} (${s.id}): ${s.description}${whenHint}${subHint}${refHint}`;
    }),
  ];
  return lines.join("\n");
}
