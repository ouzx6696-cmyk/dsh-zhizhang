import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { sha256 } from "../fs/hash.js";
import { readTextIfExists } from "../fs/read.js";
import { normalizePathKey, resolveInsideAsync } from "../fs/sandbox.js";
import type { SubagentKind } from "../tool/roles.js";
import {
  detectSkillCompatibility,
  scanSkillReferences,
  type SkillCompatMode,
  type SkillDiagnostic,
  type SkillSource,
} from "./compat.js";
import { parseSkillDocument } from "./frontmatter.js";
import { extractMarkdownSections, truncateAtBoundary } from "./markdown.js";
import { loadStylePack } from "./style-packs.js";

export interface SkillRoots {
  /** 当前模式内置技能包目录，例如 packages/<mode>/skills */
  builtinDir: string;
  /** 用户自定义技能目录，例如 ~/.zhizhang/skills（支持扁平放置与按 mode 分目录） */
  userDir?: string;
  /** 工作区随书技能目录，例如 <workspace>/.zhizhang/skills */
  workspaceDir?: string;
  /** 用户挂载的外部只读技能目录列表 */
  extraDirs?: readonly string[];
  /** 已停用的技能 ID 集合（热插拔屏蔽） */
  disabledIds?: ReadonlySet<string>;
  /** 当前模式原生原子工具名列表（由 ModeAgentSpec 注入，供外部技能兼容性识别） */
  nativeToolNames?: readonly string[];
}

export interface SkillSummary {
  id: string;
  name: string;
  command: string;
  description: string;
  mode: string;
  when?: string;
  phase?: string;
  defaultSubagent?: SubagentKind;
  styleOverlay: boolean;
  references: string[];
  source: SkillSource;
  enabled: boolean;
  compat: SkillCompatMode;
  allowedTools?: string[];
  dir: string;
}

export interface LoadedSkill extends SkillSummary {
  body: string;
  appliedStyle?: string;
  hash: string;
  omitted: string[];
}

interface CacheEntry<T> {
  sig: string;
  value: T;
}

const MAX_SKILL_CACHE = 64;
const skillBodyCache = new Map<string, CacheEntry<{ body: string; hash: string }>>();
const skillListCache = new Map<
  string,
  CacheEntry<{ skills: SkillSummary[]; diagnostics: SkillDiagnostic[] }>
>();

/** 统一三级 Skill 参考文件解析：references/ → 技能根目录 → 内置 _shared/。 */
export async function resolveSkillReferenceText(
  skillDir: string,
  builtinDir: string,
  rawRef: string,
  opts: { strict?: boolean } = {},
): Promise<{ cleanRef: string; underRefs: string; text?: string }> {
  const stripped = rawRef
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
  const cleanRef = stripped.endsWith(".md") ? stripped : `${stripped}.md`;
  const underRefs = cleanRef.replace(/^references\/+/i, "");
  const firstTry = await resolveInsideAsync(path.join(skillDir, "references"), underRefs).catch(
    () => undefined,
  );
  let text = firstTry ? await readTextIfExists(firstTry) : undefined;
  if (text === undefined) {
    const secondTry = opts.strict
      ? await resolveInsideAsync(skillDir, cleanRef)
      : await resolveInsideAsync(skillDir, cleanRef).catch(() => undefined);
    text = secondTry ? await readTextIfExists(secondTry) : undefined;
  }
  if (text === undefined) {
    const sharedTry = await resolveInsideAsync(path.join(builtinDir, "_shared"), underRefs).catch(
      () => undefined,
    );
    text = sharedTry ? await readTextIfExists(sharedTry) : undefined;
  }
  return { cleanRef, underRefs, text };
}

const cmpAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function invalidateSkillCache(): void {
  skillBodyCache.clear();
  skillListCache.clear();
}

async function dirSignature(rootDir: string): Promise<string> {
  const st = await fs.stat(rootDir).catch(() => undefined);
  if (!st) return "missing";
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const sharedSt = await fs.stat(path.join(rootDir, "_shared")).catch(() => undefined);
  const parts = [`root:${st.mtimeMs}`, ...(sharedSt ? [`_shared:${sharedSt.mtimeMs}`] : [])];
  for (const e of [...entries].sort((a, b) => cmpAscii(a.name, b.name))) {
    if (!e.isDirectory() || e.name.startsWith(".") || e.name === "styles" || e.name === "_shared") {
      continue;
    }
    const skillDir = path.join(rootDir, e.name);
    const [dirSt, skillSt, subEntries] = await Promise.all([
      fs.stat(skillDir).catch(() => undefined),
      fs.stat(path.join(skillDir, "SKILL.md")).catch(() => undefined),
      fs.readdir(skillDir, { withFileTypes: true }).catch(() => []),
    ]);
    const subParts: string[] = [];
    for (const sub of [...subEntries].sort((a, b) => cmpAscii(a.name, b.name))) {
      if (!sub.isDirectory() || sub.name.startsWith(".")) continue;
      const subSt = await fs.stat(path.join(skillDir, sub.name)).catch(() => undefined);
      subParts.push(`${sub.name}=${subSt?.mtimeMs ?? -1}`);
    }
    parts.push(
      `${e.name}:${dirSt?.mtimeMs ?? -1}:${skillSt?.mtimeMs ?? -1}:${skillSt?.size ?? -1}:${subParts.join(",")}`,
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
  source: SkillSource,
  allowAnyMode: boolean,
  diagnostics: SkillDiagnostic[],
  nativeTools?: ReadonlySet<string>,
): Promise<SkillSummary[]> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const out: SkillSummary[] = [];
  for (const entry of entries.sort((a, b) => cmpAscii(a.name, b.name))) {
    if (
      !entry.isDirectory() ||
      entry.name === "styles" ||
      entry.name === "_shared" ||
      entry.name.startsWith(".")
    ) {
      continue;
    }
    const skillDir = path.join(rootDir, entry.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    const raw = await readTextIfExists(skillFile);
    if (raw === undefined) continue;
    try {
      const parsed = parseSkillDocument(raw, entry.name, allowAnyMode ? "any" : mode, skillFile, {
        tolerateMissingFrontmatter: source !== "builtin",
      });
      if (parsed.meta.mode !== "any" && parsed.meta.mode !== mode) continue;
      const refs = await scanSkillReferences(skillDir, parsed.body, parsed.meta.references);
      out.push({
        ...parsed.meta,
        references: refs,
        source,
        enabled: true,
        compat: detectSkillCompatibility(source, parsed.body, nativeTools),
        dir: skillDir,
      });
    } catch (err) {
      diagnostics.push({
        dir: skillDir,
        file: skillFile,
        source,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

/**
 * 列出当前模式可用的全部 Skill 及解析诊断（支持多根发现与热插拔启停）。
 * 扫描优先级：内置 → 外部挂载 → 工作区 → 用户目录（同 id 后者覆盖前者）。
 */
export async function listSkillsWithDiagnostics(
  mode: string,
  roots: SkillRoots,
  opts: { includeDisabled?: boolean } = {},
): Promise<{ skills: SkillSummary[]; diagnostics: SkillDiagnostic[] }> {
  const extraDirs = (roots.extraDirs ?? []).map((d) => d.trim()).filter(Boolean);
  const sigDirs = [roots.builtinDir];
  for (const dir of extraDirs) sigDirs.push(dir, path.join(dir, mode));
  if (roots.workspaceDir) sigDirs.push(roots.workspaceDir, path.join(roots.workspaceDir, mode));
  if (roots.userDir) sigDirs.push(roots.userDir, path.join(roots.userDir, mode));

  const nativeKey = (roots.nativeToolNames ?? []).join(",");
  const cacheKey = `${mode}\0${nativeKey}\0${sigDirs.map((d) => normalizePathKey(d)).join("\0")}`;
  const sig = (await Promise.all(sigDirs.map((d) => dirSignature(d)))).join("||");
  let base = skillListCache.get(cacheKey);
  if (!base || base.sig !== sig) {
    const diagnostics: SkillDiagnostic[] = [];
    const byId = new Map<string, SkillSummary>();
    const nativeTools = roots.nativeToolNames?.length ? new Set(roots.nativeToolNames) : undefined;
    const absorb = async (dir: string, source: SkillSource, anyMode: boolean) => {
      const items = await scanSkillRoot(dir, mode, source, anyMode, diagnostics, nativeTools);
      for (const s of items) byId.set(s.id, s);
    };
    await absorb(roots.builtinDir, "builtin", false);
    for (const dir of extraDirs) {
      await absorb(dir, "external", true);
      await absorb(path.join(dir, mode), "external", false);
    }
    if (roots.workspaceDir) {
      await absorb(roots.workspaceDir, "workspace", true);
      await absorb(path.join(roots.workspaceDir, mode), "workspace", false);
    }
    if (roots.userDir) {
      await absorb(roots.userDir, "user", true);
      await absorb(path.join(roots.userDir, mode), "user", false);
    }
    const sorted = [...byId.values()].sort((a, b) => cmpAscii(a.id, b.id));
    if (skillListCache.size >= 32) skillListCache.clear();
    base = { sig, value: { skills: sorted, diagnostics } };
    skillListCache.set(cacheKey, base);
  }

  const disabled = roots.disabledIds;
  const withEnabled = base.value.skills.map((s) => ({
    ...s,
    enabled: !(disabled?.has(s.id) ?? false),
  }));
  const skills = opts.includeDisabled ? withEnabled : withEnabled.filter((s) => s.enabled);
  return { skills, diagnostics: base.value.diagnostics };
}

/** 列出当前模式已启用的 Skill（Level 1 轻量索引，严格按 UTF-16 码点字典序输出）。 */
export async function listSkills(mode: string, roots: SkillRoots): Promise<SkillSummary[]> {
  const { skills } = await listSkillsWithDiagnostics(mode, roots);
  return skills;
}

function normalizeLookupKey(raw: string): string {
  return raw.trim().replace(/^\/+/, "").toLowerCase();
}

const SOURCE_PRIORITY: Readonly<Record<SkillSource, number>> = {
  user: 3,
  workspace: 2,
  external: 1,
  builtin: 0,
};

function compareSlotPriority(needle: string, a: SkillSummary, b: SkillSummary): number {
  const rankDiff = SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
  if (rankDiff !== 0) return rankDiff;
  const aExact = a.id.toLowerCase() === needle ? 1 : 0;
  const bExact = b.id.toLowerCase() === needle ? 1 : 0;
  if (bExact !== aExact) return bExact - aExact;
  return cmpAscii(a.id, b.id);
}

/** 按能力槽位优先级解析 Skill：遵循 user > workspace > external > builtin，同层级下精准 id 优先于 command。 */
export function pickSkillFromSlot(
  skills: readonly SkillSummary[],
  idOrCommand: string,
): SkillSummary | undefined {
  const needle = normalizeLookupKey(idOrCommand);
  if (!needle) return undefined;
  const matches = skills.filter(
    (s) => s.id.toLowerCase() === needle || normalizeLookupKey(s.command) === needle,
  );
  if (matches.length === 0) return undefined;
  matches.sort((a, b) => compareSlotPriority(needle, a, b));
  return matches[0];
}

export async function resolveSkillSlot(
  mode: string,
  idOrCommand: string,
  roots: SkillRoots,
): Promise<SkillSummary | undefined> {
  const all = await listSkills(mode, roots);
  return pickSkillFromSlot(all, idOrCommand);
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
  const target = await resolveSkillSlot(mode, idOrCommand, roots);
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
    const parsed = parseSkillDocument(raw, target.id, mode, skillFile, {
      tolerateMissingFrontmatter: target.source !== "builtin",
    });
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

/** Level 3：按需读取 Skill 附带的参考素材（兼容 references/ 与技能目录内任意相对路径）。 */
export async function readSkillReference(
  mode: string,
  idOrCommand: string,
  refFile: string,
  roots: SkillRoots,
  opts: { sections?: readonly string[]; maxChars?: number } = {},
): Promise<{ skillId: string; reference: string; text: string; hash: string; omitted: string[] }> {
  const target = await resolveSkillSlot(mode, idOrCommand, roots);
  if (!target) {
    throw new AppError("input.not_found", `未找到技能：${idOrCommand}`, { skill: idOrCommand });
  }
  const resolved = await resolveSkillReferenceText(target.dir, roots.builtinDir, refFile, {
    strict: true,
  });
  const { cleanRef } = resolved;
  if (resolved.text === undefined) {
    throw new AppError("input.not_found", `技能参考文档不存在：${cleanRef}`, {
      skill: target.id,
      reference: cleanRef,
    });
  }
  const omitted: string[] = [];
  let text = resolved.text.trim();
  if (opts.sections && opts.sections.length > 0) {
    const sliced = extractMarkdownSections(text, opts.sections);
    for (const m of sliced.missing) omitted.push(`${cleanRef}#${m}`);
    text = sliced.text;
  }
  const maxChars = opts.maxChars ?? 32_000;
  if (text.length > maxChars) {
    text = truncateAtBoundary(text, maxChars);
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
      const phaseHint = s.phase ? ` [阶段:${s.phase}]` : "";
      const subHint = s.defaultSubagent ? ` [推荐子代理:${s.defaultSubagent}]` : "";
      const refHint = formatRefHint(s.references);
      const whenHint = s.when ? ` 适用：${s.when}` : "";
      return `- /${s.command} (${s.id}): ${s.description}${whenHint}${phaseHint}${subHint}${refHint}`;
    }),
  ];
  return lines.join("\n");
}
