import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { atomicWrite } from "../fs/atomic.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { resolveInsideAsync, resolveResourcePathAsync } from "../fs/sandbox.js";
import { parseSkillDocument } from "./frontmatter.js";
import { invalidateSkillCache, listSkills, type SkillRoots, type SkillSummary } from "./loader.js";

function assertSafeId(value: string, label: string): string {
  const clean = value.trim();
  if (!clean || !/^[a-z0-9][a-z0-9_-]{0,59}$/i.test(clean)) {
    throw new AppError("input.invalid", `${label} 仅支持字母、数字、下划线与连字符：${value}`, {
      label,
      value,
    });
  }
  return clean;
}

function assertSafeMode(mode: string): string {
  const clean = mode.trim();
  if (!clean || !/^[a-z0-9_-]{1,32}$/i.test(clean)) {
    throw new AppError("input.invalid", `无效模式名：${mode}`, { mode });
  }
  return clean;
}

export async function readSkillRaw(
  mode: string,
  skillId: string,
  roots: SkillRoots,
): Promise<{ skill: SkillSummary; content: string; references: Record<string, string> }> {
  const all = await listSkills(mode, roots);
  const hit = all.find((s) => s.id === skillId);
  if (!hit) {
    throw new AppError("input.not_found", `未找到技能：${skillId}`, { mode, skillId });
  }
  const content = (await readTextIfExists(path.join(hit.dir, "SKILL.md"))) ?? "";
  const references: Record<string, string> = {};
  const refsDir = path.join(hit.dir, "references");
  for (const ref of hit.references) {
    const resolved = await resolveInsideAsync(refsRootOrFallback(refsDir), ref).catch(
      () => undefined,
    );
    if (!resolved) continue;
    const text = await readTextIfExists(resolved);
    if (text !== undefined) references[ref] = text;
  }
  return { skill: hit, content, references };
}

function refsRootOrFallback(refsDir: string): string {
  return refsDir;
}

export async function saveUserSkill(
  userDir: string,
  mode: string,
  skillId: string,
  content: string,
): Promise<SkillSummary> {
  const safeMode = assertSafeMode(mode);
  const safeId = assertSafeId(skillId, "skillId");
  const skillDir = await resolveResourcePathAsync(userDir, safeMode, safeId);
  const skillFile = path.join(skillDir, "SKILL.md");
  const parsed = parseSkillDocument(content, safeId, safeMode, skillFile);
  await atomicWrite(skillFile, content);
  invalidateSkillCache();
  return {
    ...parsed.meta,
    id: parsed.meta.id || safeId,
    source: "user",
    dir: skillDir,
  };
}

export async function deleteUserSkill(
  userDir: string,
  mode: string,
  skillId: string,
): Promise<boolean> {
  const safeMode = assertSafeMode(mode);
  const safeId = assertSafeId(skillId, "skillId");
  const skillDir = await resolveResourcePathAsync(userDir, safeMode, safeId);
  try {
    await fs.rm(skillDir, { recursive: true, force: false });
    invalidateSkillCache();
    return true;
  } catch (err) {
    if (isEnoent(err)) return false;
    throw classify(err);
  }
}

function rewriteFrontmatterIds(raw: string, targetId: string): string {
  const fmMatch = /^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?[\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ""));
  if (!fmMatch) return raw;
  let header = fmMatch[2];
  header = /^id\s*:/m.test(header)
    ? header.replace(/^id\s*:.*$/m, `id: ${targetId}`)
    : `id: ${targetId}\n${header}`;
  header = /^command\s*:/m.test(header)
    ? header.replace(/^command\s*:.*$/m, `command: ${targetId}`)
    : `${header}\ncommand: ${targetId}`;
  return `${fmMatch[1]}${header}${fmMatch[3]}`;
}

async function copyRefsRecursive(srcDir: string, destDir: string, prefix = ""): Promise<string[]> {
  const entries = await fs.readdir(srcDir, { withFileTypes: true }).catch(() => []);
  const copied: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied.push(...(await copyRefsRecursive(srcPath, destPath, rel)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      const refText = await readTextIfExists(srcPath);
      if (refText !== undefined) {
        await atomicWrite(destPath, refText);
        copied.push(rel);
      }
    }
  }
  return copied;
}

export async function forkBuiltinSkill(
  roots: SkillRoots,
  mode: string,
  sourceId: string,
  targetId: string,
): Promise<SkillSummary> {
  if (!roots.userDir) {
    throw new AppError("input.invalid", "未配置用户技能目录", { mode, sourceId });
  }
  const safeMode = assertSafeMode(mode);
  const safeSource = assertSafeId(sourceId, "sourceId");
  const safeTarget = assertSafeId(targetId, "targetId");
  const srcDir = await resolveResourcePathAsync(roots.builtinDir, safeSource);
  const raw = await readTextIfExists(path.join(srcDir, "SKILL.md"));
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到内置技能：${safeSource}`, {
      sourceId: safeSource,
    });
  }
  const destDir = await resolveResourcePathAsync(roots.userDir, safeMode, safeTarget);
  if (await fs.stat(destDir).catch(() => undefined)) {
    throw new AppError("storage.conflict", `自定义技能已存在：${safeTarget}`, {
      targetId: safeTarget,
    });
  }
  const patched = rewriteFrontmatterIds(raw, safeTarget);
  await atomicWrite(path.join(destDir, "SKILL.md"), patched);
  const refFiles = await copyRefsRecursive(
    path.join(srcDir, "references"),
    path.join(destDir, "references"),
  );
  invalidateSkillCache();
  const parsed = parseSkillDocument(patched, safeTarget, safeMode, path.join(destDir, "SKILL.md"));
  return {
    ...parsed.meta,
    references: refFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    source: "user",
    dir: destDir,
  };
}
