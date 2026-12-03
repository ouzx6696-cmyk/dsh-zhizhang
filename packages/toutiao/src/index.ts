import type { ModeModule, PipelineDefinition } from "@zhizhang/core/pipeline";
import { articlePipeline } from "./pipelines/article/index.js";
import { toutiaoAssistantTools } from "./tools/assistant.js";

export * from "./domain/index.js";
export * from "./rules/index.js";
export * from "./storage/index.js";
export * from "./view/index.js";
export * as commands from "./commands/index.js";

const TOUTIAO_ASSISTANT_RULES = [
  "当前模式：今日头条图文。标题字数上限、质检硬闸与交稿末句由规则脚本裁定，你不要自行改口径，也不要为刷分硬塞口语垫话。",
  "推进文章用 toutiao_start_article（默认单轨直出，需要对比切口时可传 draftCount: 2）；读取质检明细用 toutiao_read_qa_report；对比两版草稿用 toutiao_diff_drafts；作者发来新素材/原文时，直接调用 toutiao_propose_source 生成来源登记提案卡供一键确认。",
  "验收、交稿与状态变更只能由作者在界面上完成；避免与台账里同一内容线最近文章重复开头式和结尾式。",
] as const;

export const toutiaoModule: ModeModule<"toutiao"> = {
  mode: "toutiao",
  pipelines: {
    "toutiao.article": articlePipeline as PipelineDefinition<unknown, unknown>,
  },
  tools: (role, target) => toutiaoAssistantTools(role, target),
  profiles: {
    mode: "toutiao",
    defaultId: "default",
  },
  assistantPromptRules: TOUTIAO_ASSISTANT_RULES,
};
