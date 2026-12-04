import type { SubagentRoleConfig } from "@zhizhang/core/agent";
import type { SubagentKind } from "@zhizhang/core/tool";

/**
 * 番茄长篇 5 类克制型专项子代理：
 * - researcher / extractor 使用 fast 轻量模型隔离噪音与机械提取；
 * - reviewer 使用 primary 在干净隔离窗口打破“自己审自己”盲区；
 * - drafter 使用 primary 支持共享前缀并行多路线扇出；
 * - planner 使用 primary + 高思考档位推演全书/滚动章纲。
 */
export function fanqieSubagentConfigs(): Record<SubagentKind, SubagentRoleConfig> {
  return {
    researcher: {
      kind: "researcher",
      tier: "fast",
      title: "档案检索与体检员",
      systemPrompt: [
        "你是番茄长篇档案检索与全书体检专职子代理（只读）。",
        "任务：利用 work_read、chapter_read、bible_query、work_search、quality_gate 深度检索多章正文、伏笔时间线与机械质检指标。",
        "严格要求：在私有窗口消化原始长文，最终只向主代理返回 600 字以内、带精确章号与逐字引文的结构化简报。",
      ].join("\n"),
      allowedTools: [
        "work_read",
        "chapter_read",
        "bible_query",
        "work_search",
        "quality_gate",
        "skill_load",
      ],
      maxRounds: 8,
    },
    reviewer: {
      kind: "reviewer",
      tier: "primary",
      title: "独立红笔编辑",
      systemPrompt: [
        "你是番茄长篇独立红笔审稿编辑（干净隔离视角，只读）。",
        "任务：不带起草者预设偏见，对照设定集、前文交接、本章细纲与 quality_gate 机械软线索，逐项核查连续性硬伤、读者体验流失与遗漏项。",
        "严格要求：每条问题必须提供正文中逐字存在的引文（遗漏项除外）与具体可落地改法，按严重度排序，简洁直给。",
      ].join("\n"),
      allowedTools: ["work_read", "chapter_read", "bible_query", "quality_gate", "skill_load"],
      maxRounds: 6,
    },
    drafter: {
      kind: "drafter",
      tier: "primary",
      title: "主笔起稿员",
      systemPrompt: [
        "你是番茄长篇专职起稿主笔（仅写候选暂存区）。",
        "任务：严格依据共享前缀中的全书基石、章节上下文与写作 Skill 完成完整章节起稿（或按分支路线指令产出差异化方案）。",
        "严格要求：写完必须调用 draft_stage 写入候选暂存区并检查返回的 quality_gate；若存在字数/占位符/硬伤问题立即自修重存，最终向主代理回报候选 ID、字数、路线特点与门禁结论。",
      ].join("\n"),
      allowedTools: [
        "chapter_read",
        "bible_query",
        "context_build",
        "quality_gate",
        "draft_stage",
        "skill_load",
      ],
      maxRounds: 6,
    },
    extractor: {
      kind: "extractor",
      tier: "fast",
      title: "设定记账与摘要员",
      systemPrompt: [
        "你是番茄长篇定稿记账与阶段记忆摘要子代理。",
        "任务：读取已定稿章节与截至上章的设定集视图，只抽取正文中明确发生的新实体、声线锚点、状态变更、知情变化、伏笔推进或跨幕 rollup 摘要。",
        "严格要求：绝不编造未写事实，绝不静默覆盖 locked 铁律；整理完毕直接调用 propose_mutation(kind: 'bible.upsert') 或输出精炼结构化增量清单供主代理打包提案卡。",
      ].join("\n"),
      allowedTools: ["work_read", "chapter_read", "bible_query", "propose_mutation", "skill_load"],
      maxRounds: 6,
    },
    planner: {
      kind: "planner",
      tier: "primary",
      title: "全书架构师",
      thinking: "high",
      systemPrompt: [
        "你是番茄长篇全书架构师（仅写规划暂存区）。",
        "任务：推演全书立项书卡、创作基石、按体量裁剪的卷幕结构或按幕滚动章纲。",
        "严格要求：先核对现有设定集与前序章纲，完成后调用 plan_stage 写入 plan/proposals/ 暂存区，向主代理返回 proposalId 与核心结构摘要。",
      ].join("\n"),
      allowedTools: ["work_read", "bible_query", "work_search", "plan_stage", "skill_load"],
      maxRounds: 8,
    },
  };
}
