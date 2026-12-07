import type { Parser } from "@zhizhang/core/schema";
import { FANQIE_COMMAND_SPECS } from "./fanqie.js";
import { LIBRARY_COMMAND_SPECS } from "./library.js";
import { SKILL_COMMAND_SPECS } from "./skills.js";
import type { CommandAccess, CommandPolicy, CommandSpec } from "./spec.js";
import { TOUTIAO_COMMAND_SPECS } from "./toutiao.js";

export type {
  ReferenceBindingView,
  SkillDetailView,
  SkillDiagnosticView,
  SkillSummaryView,
  StylePackView,
  TechniqueCardView,
} from "./views.js";
export type { CommandAccess, CommandPolicy, CommandRefreshScope } from "./spec.js";

const COMMAND_SPECS = {
  ...FANQIE_COMMAND_SPECS,
  ...TOUTIAO_COMMAND_SPECS,
  ...SKILL_COMMAND_SPECS,
  ...LIBRARY_COMMAND_SPECS,
};

type SpecMap = typeof COMMAND_SPECS;

export type WorkbenchCommand = keyof SpecMap;

export type CommandInput<K extends WorkbenchCommand> =
  SpecMap[K] extends CommandSpec<infer Input, unknown, CommandAccess> ? Input : never;

export type CommandResult<K extends WorkbenchCommand> =
  SpecMap[K] extends CommandSpec<unknown, infer Result, CommandAccess> ? Result : never;

const TYPED_SPECS: {
  readonly [K in WorkbenchCommand]: CommandSpec<CommandInput<K>, CommandResult<K>>;
} = COMMAND_SPECS;

/** 读写与广播策略的唯一来源：直接指向单源命令注册表。 */
export const COMMAND_POLICY: { readonly [K in WorkbenchCommand]: CommandPolicy } = COMMAND_SPECS;

/** 解析并校验任意工作台命令的入参（与 WorkbenchCommand 编译期一一对应）。 */
export function parseCommandInput<K extends WorkbenchCommand>(
  command: K,
  raw: unknown,
  at = "$input",
): CommandInput<K> {
  const parse: Parser<CommandInput<K>> = TYPED_SPECS[command].input;
  return parse(raw, at);
}
