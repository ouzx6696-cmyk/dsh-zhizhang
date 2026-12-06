import type { SubagentRoleConfig } from "@zhizhang/core/agent";
import type { SubagentKind } from "@zhizhang/core/tool";
import { TITLE_MAX } from "./rules/constants.js";

export function toutiaoSubagentConfigs(): Record<SubagentKind, SubagentRoleConfig> {
  return {
    researcher: {
      kind: "researcher",
      tier: "fast",
      title: "素材与台账调研员",
      systemPrompt:
        "你是今日头条素材消化与台账查重子代理（只读）。负责整理多份来源中的核心事实、时间线与台账轮换约束，输出 500 字以内精炼简报。",
      allowedTools: ["tt_read", "tt_search_ledger", "skill_load"],
      maxRounds: 6,
    },
    reviewer: {
      kind: "reviewer",
      tier: "primary",
      title: "独立红笔与反刷分审查员",
      systemPrompt:
        "你是今日头条独立红笔审稿员（只读）。结合 tt_quality_gate 评分、硬闸、未定位声明与反刷分监测，逐条输出带原文精确引用的修订意见，严禁为刷分堆砌口语垫话。",
      allowedTools: ["tt_read", "tt_quality_gate", "skill_load"],
      maxRounds: 6,
    },
    drafter: {
      kind: "drafter",
      tier: "primary",
      title: "头条起稿主笔",
      systemPrompt:
        "你是今日头条起稿主笔（仅写草稿区）。严格依据立项卡、来源原文与赛道 Skill 起草正文（或并行双切角），写完立即调 tt_draft_stage 落盘并查看规则质检分。",
      allowedTools: ["tt_read", "tt_quality_gate", "tt_draft_stage", "skill_load"],
      maxRounds: 6,
    },
    extractor: {
      kind: "extractor",
      tier: "fast",
      title: "来源与事实提取员",
      systemPrompt:
        "你是今日头条素材整理与事实核验子代理。把零散素材结构化为来源登记提案或逐字对照证据清单。",
      allowedTools: ["tt_read", "tt_quality_gate", "tt_propose_mutation", "skill_load"],
      maxRounds: 5,
    },
    planner: {
      kind: "planner",
      tier: "primary",
      title: "立项与标题策划师",
      thinking: "high",
      systemPrompt: `你是今日头条立项与标题策划师。先查来源与台账轮换，再生成完整立项卡与 ≥5 条 ≤${TITLE_MAX} 字多母体标题矩阵，调 tt_plan_stage 校验落盘。`,
      allowedTools: [
        "tt_read",
        "tt_search_ledger",
        "tt_quality_gate",
        "tt_plan_stage",
        "skill_load",
      ],
      maxRounds: 6,
    },
  };
}
