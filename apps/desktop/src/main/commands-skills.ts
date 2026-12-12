/**
 * skills.* 命令：标准 SKILL.md 技能与风格包的查询、读取、编辑、复制与删除。
 * 内置技能只读（随包 skills/<mode>/<id>/SKILL.md），作者自定义技能在状态目录 skills/<mode>/<id>/SKILL.md。
 */
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import {
  deleteUserSkill,
  forkBuiltinSkill,
  listSkillsWithDiagnostics,
  listStylePacks,
  parseSkillDocument,
  readSkillRaw,
  saveUserSkill,
  type SkillRoots,
  type SkillSummary,
  type StylePackSummary,
} from "@zhizhang/core/skills";
import type {
  SkillDiagnosticView,
  SkillSummaryView,
  StylePackView,
} from "../shared/contract/index.js";
import { ModeRegistry } from "./modes.js";
import type { Mode } from "../shared/views.js";
import type { CommandGroup, CommandHandler } from "./commands-shared.js";

export interface SkillDirs {
  builtin(mode: Mode): string;
  userDir: string;
  workspaceDir?(): string | undefined;
  extraDirs?(): readonly string[];
  disabledIds?(): ReadonlySet<string>;
}

export function skillRootsFor(dirs: SkillDirs, mode: Mode): SkillRoots {
  const wsRoot = dirs.workspaceDir?.();
  const extraDirs = dirs.extraDirs?.();
  const disabledIds = dirs.disabledIds?.();
  const nativeToolNames = ModeRegistry.get(mode)
    .tools("lead", { mode, path: "" })
    .map((t) => t.name);
  return {
    builtinDir: dirs.builtin(mode),
    userDir: dirs.userDir,
    ...(wsRoot ? { workspaceDir: path.join(wsRoot, ".zhizhang", "skills") } : {}),
    ...(extraDirs?.length ? { extraDirs } : {}),
    ...(disabledIds?.size ? { disabledIds } : {}),
    ...(nativeToolNames.length ? { nativeToolNames } : {}),
  };
}

function toSkillView(s: SkillSummary): SkillSummaryView {
  return {
    id: s.id,
    name: s.name,
    command: s.command,
    description: s.description,
    mode: s.mode,
    ...(s.phase ? { phase: s.phase } : {}),
    ...(s.when ? { when: s.when } : {}),
    ...(s.defaultSubagent ? { defaultSubagent: s.defaultSubagent } : {}),
    styleOverlay: s.styleOverlay,
    references: [...s.references],
    source: s.source,
    enabled: s.enabled,
    compat: s.compat,
    ...(s.allowedTools?.length ? { allowedTools: [...s.allowedTools] } : {}),
  };
}

function toStyleView(s: StylePackSummary): StylePackView {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    mode: s.mode,
    source: s.source,
  };
}

export const SKILLS_HANDLERS: { [K in CommandGroup<"skills">]: CommandHandler<K> } = {
  async "skills.list"(input, ctx) {
    const roots = skillRootsFor(ctx.skills, input.mode);
    const [listed, styles] = await Promise.all([
      listSkillsWithDiagnostics(input.mode, roots, { includeDisabled: true }),
      listStylePacks(input.mode, roots),
    ]);
    const diagnostics: SkillDiagnosticView[] = listed.diagnostics.map((d) => ({
      dir: path.basename(d.dir),
      file: path.basename(d.file),
      source: d.source,
      reason: d.reason,
    }));
    return {
      mode: input.mode,
      skills: listed.skills.map(toSkillView),
      styles: styles.map(toStyleView),
      ...(diagnostics.length > 0 ? { diagnostics } : {}),
    };
  },

  async "skills.get"(input, ctx) {
    const roots = skillRootsFor(ctx.skills, input.mode);
    const loaded = await readSkillRaw(input.mode, input.skillId, roots);
    return {
      skill: toSkillView(loaded.skill),
      content: loaded.content,
      references: loaded.references,
    };
  },

  async "skills.save"(input, ctx) {
    const parsed = parseSkillDocument(
      input.content,
      input.skillId,
      input.mode,
      `${input.skillId}/SKILL.md`,
      { tolerateMissingFrontmatter: true },
    );
    if (!parsed.body.trim()) {
      throw new AppError("input.invalid", "技能正文不能为空", { field: "content" });
    }
    const roots = skillRootsFor(ctx.skills, input.mode);
    if (input.operation === "install") {
      const existing = await listSkillsWithDiagnostics(input.mode, roots, {
        includeDisabled: true,
      });
      if (existing.skills.some((s) => s.id === parsed.meta.id || s.id === input.skillId))
        throw new AppError("storage.conflict", "同名技能已存在，请先改名");
    }
    const saved = await saveUserSkill(
      ctx.skills.userDir,
      input.mode,
      input.skillId,
      input.content,
      input.references,
      roots.nativeToolNames,
      input.operation,
    );
    return { skill: toSkillView(saved) };
  },

  async "skills.fork"(input, ctx) {
    const roots = skillRootsFor(ctx.skills, input.mode);
    const forked = await forkBuiltinSkill(roots, input.mode, input.sourceId, input.targetId);
    return { skill: toSkillView(forked) };
  },

  async "skills.delete"(input, ctx) {
    const deleted = await deleteUserSkill(ctx.skills.userDir, input.mode, input.skillId);
    return { deleted };
  },
};
