import type { ModeTarget } from "@zhizhang/core/agent";
import type { Role, ToolDefinition } from "@zhizhang/core/tool";
import { fanqieGateTools } from "./gate-tools.js";
import { fanqieMutationTools } from "./mutation-tools.js";
import { fanqieReadTools } from "./read-tools.js";
import { fanqieSearchTools } from "./search-tools.js";
import { fanqieStageTools } from "./stage-tools.js";

/**
 * 番茄长篇正交原子工具集（10 个，按 name 字典序稳定排列以保护 KV-Cache Tier 0 前缀）。
 */
export function fanqieTools(role: Role, target: ModeTarget): ToolDefinition[] {
  const work = target.path;
  const all = [
    ...fanqieReadTools(work),
    ...fanqieSearchTools(work),
    ...fanqieGateTools(work),
    ...fanqieStageTools(work),
    ...fanqieMutationTools(work),
  ];
  return all
    .filter((tool) => tool.roles.includes(role))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
