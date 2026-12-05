import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { atomicWrite } from "../fs/atomic.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { resolveInsideAsync, resolveResourcePathAsync } from "../fs/sandbox.js";
import { detectSkillCompatibility, scanSkillReferences } from "./compat.js";
import { parseSkillDocument } from "./frontmatter.js";
import {
  invalidateSkillCache,
  listSkillsWithDiagnostics,
  type SkillRoots,
  type SkillSummary,
} from "./loader.js";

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
  const { skills } = await listSkillsWithDiagnostics(mode, roots, { includeDisabled: true });
  const hit = skills.find((s) => s.id === skillId);
  if (!hit) {
    throw new AppError("input.not_found", `未找到技能：${skillId}`, { mode, skillId });
  }
  const content = (await readTextIfExists(path.join(hit.dir, "SKILL.md"))) ?? "";
  const references: Record<string, string> = {};
  const refsDir = path.join(hit.dir, "references");
  for (const ref of hit.references) {
    const cleanRef = ref.replace(/\\/g, "/").replace(/^\.\/+/, "");
    const underRefs = cleanRef.replace(/^references\/+/i, "");
    const first = await resolveInsideAsync(refsDir, underRefs).catch(() => undefined);
    let text = first ? await readTextIfExists(first) : undefined;
    if (text === undefined) {
      const second = await resolveInsideAsync(hit.dir, cleanRef).catch(() => undefined);
      text = second ? await readTextIfExists(second) : undefined;
    }
    if (text === undefined) {
      const shared = await resolveInsideAsync(
        path.join(roots.builtinDir, "_shared"),
        underRefs,
      ).catch(() => undefined);
      text = shared ? await readTextIfExists(shared) : undefined;
    }
    if (text !== undefined) references[ref] = text;
  }
  return { skill: hit, content, references };
}

export interface SkillReferenceInput {
  path: string;
  content: string;
}

export async function saveUserSkill(
  userDir: string,
  mode: string,
  skillId: string,
  content: string,
  references: readonly SkillReferenceInput[] = [],
): Promise<SkillSummary> {
  const safeMode = assertSafeMode(mode);
  const safeId = assertSafeId(skillId, "skillId");
  const skillDir = await resolveResourcePathAsync(userDir, safeMode, safeId);
  const skillFile = path.join(skillDir, "SKILL.md");
  const parsed = parseSkillDocument(content, safeId, safeMode, skillFile, {
    tolerateMissingFrontmatter: true,
  });
  await atomicWrite(skillFile, content);
  for (const ref of references) {
    const cleanRel = ref.path
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "");
    if (!cleanRel || !cleanRel.endsWith(".md") || cleanRel === "SKILL.md") {
      throw new AppError("input.invalid", `非法技能参考路径：${ref.path}`, { path: ref.path });
    }
    const dest = await resolveInsideAsync(skillDir, cleanRel);
    await atomicWrite(dest, ref.content);
  }
  invalidateSkillCache();
  const refs = await scanSkillReferences(skillDir, parsed.body, parsed.meta.references);
  return {
    ...parsed.meta,
    id: parsed.meta.id || safeId,
    references: refs,
    source: "user",
    enabled: true,
    compat: detectSkillCompatibility("user", parsed.body),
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
  const copiedSet = new Set(refFiles);
  const preParsed = parseSkillDocument(raw, safeSource, safeMode, path.join(srcDir, "SKILL.md"));
  for (const ref of preParsed.meta.references) {
    const cleanRef = ref.replace(/\\/g, "/").replace(/^\.\/+/, "");
    const underRefs = cleanRef.replace(/^references\/+/i, "");
    if (copiedSet.has(underRefs) || copiedSet.has(cleanRef)) continue;
    const sharedSrc = await resolveInsideAsync(
      path.join(roots.builtinDir, "_shared"),
      underRefs,
    ).catch(() => undefined);
    const sharedText = sharedSrc ? await readTextIfExists(sharedSrc) : undefined;
    if (sharedText !== undefined) {
      const destRef = await resolveInsideAsync(path.join(destDir, "references"), underRefs);
      await atomicWrite(destRef, sharedText);
      refFiles.push(underRefs);
      copiedSet.add(underRefs);
    }
  }
  invalidateSkillCache();
  const parsed = parseSkillDocument(patched, safeTarget, safeMode, path.join(destDir, "SKILL.md"));
  return {
    ...parsed.meta,
    references: refFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    source: "user",
    enabled: true,
    compat: detectSkillCompatibility("user", parsed.body),
    dir: destDir,
  };
}
