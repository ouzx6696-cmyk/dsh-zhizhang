import { randomUUID } from "node:crypto";
import { defaultLockService } from "../lock/service.js";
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
  resolveSkillReferenceText,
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
  for (const ref of hit.references) {
    const resolved = await resolveSkillReferenceText(hit.dir, roots.builtinDir, ref);
    if (resolved.text !== undefined) references[ref] = resolved.text;
  }
  return { skill: hit, content, references };
}

export interface SkillReferenceInput {
  path: string;
  content: string;
}

export type SkillWriteMode = "edit" | "install" | "restore";
async function exists(dir: string) {
  try {
    await fs.stat(dir);
    return true;
  } catch (err) {
    if (isEnoent(err)) return false;
    throw err;
  }
}

async function publishPackage(
  active: string,
  mode: SkillWriteMode,
  build: (staging: string) => Promise<SkillSummary>,
) {
  await fs.mkdir(path.dirname(active), { recursive: true });
  return defaultLockService.write({ kind: "library", path: active }, async () => {
    const previous = path.join(path.dirname(active), ".previous-" + path.basename(active));
    const present = await exists(active);
    if (mode === "install" && present)
      throw new AppError("storage.conflict", "技能已存在，请更换名称后导入");
    const restore = mode === "restore";
    if (restore && !(await exists(previous)))
      throw new AppError("input.not_found", "没有可恢复的上一版技能");
    const staging = await fs.mkdtemp(path.join(path.dirname(active), ".skill-"));
    const old = previous + "-" + randomUUID();
    try {
      if (restore || (mode === "edit" && present)) {
        const source = restore ? previous : active;
        await fs.cp(source, staging, {
          recursive: true,
          filter: async (file) => {
            if ((await fs.lstat(file)).isSymbolicLink())
              throw new AppError("input.invalid", "技能包内不允许符号链接");
            return true;
          },
        });
      }
      const summary = await build(staging);
      const hasPrevious = await exists(previous);
      if (hasPrevious) await fs.rename(previous, old);
      try {
        if (present) await fs.rename(active, previous);
        try {
          await fs.rename(staging, active);
        } catch (err) {
          if (present) await fs.rename(previous, active);
          throw err;
        }
      } catch (err) {
        if (hasPrevious && !(await exists(previous))) await fs.rename(old, previous);
        throw err;
      }
      invalidateSkillCache();
      if (hasPrevious) await fs.rm(old, { recursive: true, force: true }).catch(() => undefined);
      return { ...summary, dir: active };
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

export async function saveUserSkill(
  userDir: string,
  mode: string,
  skillId: string,
  content: string,
  references: readonly SkillReferenceInput[] = [],
  nativeToolNames?: readonly string[],
  operation: SkillWriteMode = "edit",
): Promise<SkillSummary> {
  const safeMode = assertSafeMode(mode);
  const safeId = assertSafeId(skillId, "skillId");
  const dest = await resolveResourcePathAsync(userDir, safeMode, safeId);
  return publishPackage(dest, operation, async (skillDir) => {
    if (operation === "restore") {
      content = await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8");
      references = [];
    }
    const seen = new Set<string>();
    const skillFile = path.join(skillDir, "SKILL.md");
    const parsed = parseSkillDocument(content, safeId, safeMode, skillFile, {
      tolerateMissingFrontmatter: true,
    });
    if (operation === "install" && parsed.meta.id && parsed.meta.id !== safeId)
      throw new AppError("input.invalid", "技能标识与导入目录不一致");
    await atomicWrite(skillFile, content);
    for (const ref of references) {
      const cleanRel = ref.path
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\.\/+/, "");
      if (
        !cleanRel ||
        !cleanRel.endsWith(".md") ||
        cleanRel.toLowerCase() === "skill.md" ||
        seen.has(cleanRel.toLowerCase())
      ) {
        throw new AppError("input.invalid", `非法技能参考路径：${ref.path}`, { path: ref.path });
      }
      seen.add(cleanRel.toLowerCase());
      const dest = await resolveInsideAsync(skillDir, cleanRel);
      await atomicWrite(dest, ref.content);
    }
    invalidateSkillCache();
    if (operation !== "edit")
      for (const ref of parsed.meta.references) {
        const resolved = await resolveSkillReferenceText(skillDir, skillDir, ref, { strict: true });
        if (resolved.text === undefined)
          throw new AppError("input.invalid", "缺少技能参考文件：" + ref);
      }
    const refs = await scanSkillReferences(skillDir, parsed.body, parsed.meta.references);
    return {
      ...parsed.meta,
      id: parsed.meta.id || safeId,
      references: refs,
      source: "user",
      enabled: true,
      compat: detectSkillCompatibility("user", parsed.body, nativeToolNames),
      dir: skillDir,
    };
  });
}

export async function deleteUserSkill(
  userDir: string,
  mode: string,
  skillId: string,
): Promise<boolean> {
  const safeMode = assertSafeMode(mode);
  const safeId = assertSafeId(skillId, "skillId");
  const skillDir = await resolveResourcePathAsync(userDir, safeMode, safeId);
  return defaultLockService.write({ kind: "library", path: skillDir }, async () => {
    try {
      await fs.rm(path.join(path.dirname(skillDir), ".previous-" + safeId), {
        recursive: true,
        force: true,
      });
      await fs.rm(skillDir, { recursive: true, force: false });
      invalidateSkillCache();
      return true;
    } catch (err) {
      if (isEnoent(err)) return false;
      throw classify(err);
    }
  });
}

function rewriteFrontmatterIds(raw: string, targetId: string, sourceCommand: string): string {
  const fmMatch = /^(---\r?\n)([\s\S]*?)(\r?\n---\r?\n?[\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ""));
  if (!fmMatch) return raw;
  let header = fmMatch[2];
  header = /^id\s*:/m.test(header)
    ? header.replace(/^id\s*:.*$/m, `id: ${targetId}`)
    : `id: ${targetId}\n${header}`;
  if (!/^command\s*:/m.test(header)) {
    header = `${header}\ncommand: ${sourceCommand}`;
  }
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
  const target = await resolveResourcePathAsync(roots.userDir, safeMode, safeTarget);
  return publishPackage(target, "install", async (destDir) => {
    const patched = rewriteFrontmatterIds(raw, safeTarget, safeSource);
    await atomicWrite(path.join(destDir, "SKILL.md"), patched);
    const refFiles = await copyRefsRecursive(
      path.join(srcDir, "references"),
      path.join(destDir, "references"),
    );
    const copiedSet = new Set(refFiles);
    const preParsed = parseSkillDocument(raw, safeSource, safeMode, path.join(srcDir, "SKILL.md"));
    for (const ref of preParsed.meta.references) {
      const resolved = await resolveSkillReferenceText(srcDir, roots.builtinDir, ref);
      if (copiedSet.has(resolved.underRefs) || copiedSet.has(resolved.cleanRef)) continue;
      if (resolved.text === undefined)
        throw new AppError("input.invalid", "缺少内置参考文件：" + ref);
      {
        const destRef = await resolveInsideAsync(
          path.join(destDir, "references"),
          resolved.underRefs,
        );
        await atomicWrite(destRef, resolved.text);
        refFiles.push(resolved.underRefs);
        copiedSet.add(resolved.underRefs);
      }
    }
    invalidateSkillCache();
    const parsed = parseSkillDocument(
      patched,
      safeTarget,
      safeMode,
      path.join(destDir, "SKILL.md"),
    );
    return {
      ...parsed.meta,
      references: refFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      source: "user",
      enabled: true,
      compat: detectSkillCompatibility("user", parsed.body, roots.nativeToolNames),
      dir: destDir,
    };
  });
}
