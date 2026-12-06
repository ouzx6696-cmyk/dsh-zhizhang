import path from "node:path";
import type { ModeAgentSpec, ModeTarget, WorkspaceDeltaSnapshot } from "@zhizhang/core/agent";
import { readJson, sha256 } from "@zhizhang/core/fs";
import { PASS_SCORE, TITLE_MAX } from "./rules/constants.js";
import { ArticleMetaSchema, listDraftFiles } from "./storage/articles.js";
import { toutiaoSubagentConfigs } from "./subagents.js";
import { toutiaoTools } from "./tools/index.js";

const TOUTIAO_SYSTEM_RULES = [
  `当前模式：今日头条图文。标题字数上限（≤${TITLE_MAX}字）、质检及格线（≥${PASS_SCORE}分且零硬闸）与交稿固定末句由纯 TS 规则引擎 tt_quality_gate 裁定，避免机械堆砌口语垫话或拆小标题刷分。`,
  "按需加载技能：立项/标题矩阵用 skill_load('tt-plan')；起稿/双切角用 skill_load('tt-write')；证据核验与反刷分精修用 skill_load('tt-polish')；验收与交稿核对用 skill_load('tt-deliver')。",
  "作者发来新素材原文时直接调用 tt_propose_mutation(kind: 'source.register') 生成确认卡；写完稿件经 tt_draft_stage 自动跑质检，不达标立即自修闭环；局部小改用 tt_patch_propose 推原地 Diff；验收流转与生成交稿单必须经 tt_propose_mutation 由作者拍板。",
] as const;

async function buildToutiaoAnchor(target: ModeTarget): Promise<string> {
  const meta = await readJson(path.join(target.path, "meta.json"), ArticleMetaSchema).catch(
    () => undefined,
  );
  if (!meta) return `头条文章目录：${path.basename(target.path)}`;
  return [
    `头条文章 ID：${meta.id}`,
    `体裁与驱动：${meta.genre} / ${meta.driver}`,
    meta.chosenTitle ? `当前选定标题：${meta.chosenTitle}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function buildToutiaoDelta(target: ModeTarget): Promise<WorkspaceDeltaSnapshot> {
  const [meta, drafts] = await Promise.all([
    readJson(path.join(target.path, "meta.json"), ArticleMetaSchema).catch(() => undefined),
    listDraftFiles(target.path).catch(() => []),
  ]);
  const text = `当前状态：${meta?.status ?? "未知"}；最新草稿：${drafts[0]?.file ?? "无"}（共 ${drafts.length} 版）`;
  return { hash: sha256(text), text };
}

export * from "./domain/index.js";
export * from "./rules/index.js";
export * from "./storage/index.js";
export * from "./view/index.js";
export * as commands from "./commands/index.js";
export { toutiaoSubagentConfigs } from "./subagents.js";
export { toutiaoTools } from "./tools/index.js";

const TOUTIAO_COMPAT_TOOL_MAP = [
  "- 读稿/查来源/查台账 → `tt_read`、`tt_search_ledger`",
  "- 写立项/起稿/修订 → 暂存沙箱 `tt_plan_stage`、`tt_draft_stage`",
  "- 质检与事实核验 → `tt_quality_gate`",
  "- 正式改稿建议/入台账/交稿 → `tt_patch_propose`、`tt_propose_mutation`",
] as const;

const TOUTIAO_STAGING_TOOLS = ["tt_draft_stage", "tt_plan_stage"] as const;

const TOUTIAO_PROPOSAL_KINDS = ["toutiao.source", "toutiao.transition", "toutiao.deliver"] as const;

const TOUTIAO_CANVAS_FOCUS_PARAMS = [{ key: "article", description: "头条文章 id" }] as const;

const TOUTIAO_SKILL_KIND_MAP = new Map<string, string>([
  ["tt-write", "write"],
  ["tt-polish", "review"],
  ["tt-plan", "plan"],
  ["tt-deliver", "ledger"],
]);

export const toutiaoModule: ModeAgentSpec<"toutiao"> = {
  mode: "toutiao",
  label: "头条号",
  workspaceDirName: "头条",
  compatToolMap: TOUTIAO_COMPAT_TOOL_MAP,
  stagingToolNames: TOUTIAO_STAGING_TOOLS,
  proposalKinds: TOUTIAO_PROPOSAL_KINDS,
  canvasFocusParams: TOUTIAO_CANVAS_FOCUS_PARAMS,
  inferConversationKind: (cmd) => TOUTIAO_SKILL_KIND_MAP.get(cmd),
  tools: (role, target) => toutiaoTools(role, target),
  subagents: () => toutiaoSubagentConfigs(),
  systemRules: TOUTIAO_SYSTEM_RULES,
  buildWorkAnchor: buildToutiaoAnchor,
  buildDeltaSnapshot: buildToutiaoDelta,
};
