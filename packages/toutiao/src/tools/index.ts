import type { ModeTarget } from "@zhizhang/core/agent";
import type { Role, ToolDefinition } from "@zhizhang/core/tool";
import { toutiaoReadTools } from "./read-tools.js";
import { toutiaoStageTools } from "./stage-tools.js";

/** 今日头条正交原子工具集（7 个，按 name 字典序稳定排列以保护 KV-Cache Tier 0 前缀）。 */
export function toutiaoTools(role: Role, target: ModeTarget): ToolDefinition[] {
  const all = [...toutiaoReadTools(target.path), ...toutiaoStageTools(target.path)];
  return all
    .filter((tool) => tool.roles.includes(role))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
