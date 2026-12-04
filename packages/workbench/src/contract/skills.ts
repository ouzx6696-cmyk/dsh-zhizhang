import { lit, obj, str } from "@zhizhang/core/schema";
import { defineCommand } from "./spec.js";
import type { SkillDetailView, SkillSummaryView, StylePackView } from "./views.js";

const mode = lit("fanqie", "toutiao");
const skillId = str({ min: 1, max: 60 });

export const SKILL_COMMAND_SPECS = {
  "skills.list": defineCommand<{
    mode: string;
    skills: SkillSummaryView[];
    styles: StylePackView[];
  }>()({
    input: obj({ mode }),
    access: "read",
  }),
  "skills.get": defineCommand<SkillDetailView>()({
    input: obj({ mode, skillId }),
    access: "read",
  }),
  "skills.save": defineCommand<{ skill: SkillSummaryView }>()({
    input: obj({ mode, skillId, content: str({ min: 1, max: 200_000 }) }),
    access: "write",
    refresh: "skills",
  }),
  "skills.fork": defineCommand<{ skill: SkillSummaryView }>()({
    input: obj({ mode, sourceId: skillId, targetId: skillId }),
    access: "write",
    refresh: "skills",
  }),
  "skills.delete": defineCommand<{ deleted: boolean }>()({
    input: obj({ mode, skillId }),
    access: "write",
    refresh: "skills",
  }),
};
