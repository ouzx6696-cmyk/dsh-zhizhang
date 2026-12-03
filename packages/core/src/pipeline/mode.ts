import type { ToolDefinition } from "../tool/define.js";
import type { Role } from "../tool/roles.js";
import type { PipelineDefinition } from "./stage.js";

export interface ModeTarget {
  mode: string;
  path: string;
  subId?: string;
}

/**
 * 一种写作模式对组合根暴露的能力：流水线表、助手工具与默认方法方案。
 * 写作区命令按 COMMAND_SPECS 单源契约由组合根分派（命令契约在 workbench 层）。
 */
export interface ModeModule<M extends string = string> {
  mode: M;
  pipelines: Record<string, PipelineDefinition<unknown, unknown>>;
  tools(role: Role, target: ModeTarget): ToolDefinition[];
  profiles: { mode: M; defaultId: string };
  /** 助手系统提示词中的模式专属规则段（由各领域包自声明，宿主零硬编码）。 */
  assistantPromptRules?: readonly string[];
  /** 解析目标自身绑定的方法方案 ID（缺省回退至模式全局方案）。 */
  resolveProfileId?(target: ModeTarget): Promise<string | undefined>;
}
