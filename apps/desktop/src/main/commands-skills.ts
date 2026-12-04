/**
 * skills.* 命令：标准 SKILL.md 技能与风格包的查询、读取、编辑、复制与删除。
 * 内置技能只读（随包 skills/<mode>/<id>/SKILL.md），作者自定义技能在状态目录 skills/<mode>/<id>/SKILL.md。
 */
import { AppError } from "@zhizhang/core/errors";
import {
  deleteUserSkill,
  forkBuiltinSkill,
  listSkills,
  listStylePacks,
  parseSkillDocument,
  readSkillRaw,
  saveUserSkill,
  type SkillRoots,
  type SkillSummary,
  type StylePackSummary,
} from "@zhizhang/core/skills";
import type { SkillSummaryView, StylePackView } from "@zhizhang/workbench/contract";
import type { Mode } from "../shared/views.js";
import type { CommandGroup, CommandHandler } from "./commands-shared.js";

export interface SkillDirs {
  builtin(mode: Mode): string;
  userDir: string;
}

export function skillRootsFor(dirs: SkillDirs, mode: Mode): SkillRoots {
  return {
    builtinDir: dirs.builtin(mode),
    userDir: dirs.userDir,
  };
}

function toSkillView(s: SkillSummary): SkillSummaryView {
  return {
    id: s.id,
    name: s.name,
    command: s.command,
    description: s.description,
    mode: s.mode,
    ...(s.when ? { when: s.when } : {}),
    ...(s.defaultSubagent ? { defaultSubagent: s.defaultSubagent } : {}),
    styleOverlay: s.styleOverlay,
    references: [...s.references],
    source: s.source,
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
    const [skills, styles] = await Promise.all([
      listSkills(input.mode, roots),
      listStylePacks(input.mode, roots),
    ]);
    return {
      mode: input.mode,
      skills: skills.map(toSkillView),
      styles: styles.map(toStyleView),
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
    );
    if (!parsed.body.trim()) {
      throw new AppError("input.invalid", "技能正文不能为空", { field: "content" });
    }
    const saved = await saveUserSkill(ctx.skills.userDir, input.mode, input.skillId, input.content);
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
