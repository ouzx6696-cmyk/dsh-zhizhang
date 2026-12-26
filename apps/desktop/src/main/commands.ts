/**
 * WorkbenchCommand 分派：全部工作台命令一一对应（编译期由映射类型检查齐全）。
 * 输入先经 ../shared/contract 的单源契约 parseCommandInput 解析；
 * 所有路径必须位于写作文件夹内；领域写入逻辑统一下沉至 @zhizhang/fanqie 与 @zhizhang/toutiao 命令层。
 */
import { AppError } from "@zhizhang/core/errors";
import {
  parseCommandInput,
  type CommandResult,
  type WorkbenchCommand,
} from "../shared/contract/index.js";
import type { WorkbenchCall } from "../shared/ipc.js";
import { FANQIE_HANDLERS } from "./commands-fanqie.js";
import { LIBRARY_HANDLERS } from "./commands-library.js";
import type { CommandCtx, CommandHandler } from "./commands-shared.js";
import { SKILLS_HANDLERS } from "./commands-skills.js";
import { TOUTIAO_HANDLERS } from "./commands-toutiao.js";

export type { CommandCtx } from "./commands-shared.js";

const HANDLERS: { [K in WorkbenchCommand]: CommandHandler<K> } = {
  ...FANQIE_HANDLERS,
  ...TOUTIAO_HANDLERS,
  ...SKILLS_HANDLERS,
  ...LIBRARY_HANDLERS,
};

/** 已知命令 id 的运行时判定（IPC 边界解析用）。 */
export function isWorkbenchCommand(value: unknown): value is WorkbenchCommand {
  return typeof value === "string" && Object.hasOwn(HANDLERS, value);
}

async function run<K extends WorkbenchCommand>(
  command: K,
  raw: unknown,
  ctx: CommandCtx,
): Promise<CommandResult<K>> {
  const handler: CommandHandler<K> = HANDLERS[command];
  return handler(parseCommandInput(command, raw, "$input"), ctx);
}

export async function dispatchWorkbenchCommand(
  call: WorkbenchCall,
  ctx: CommandCtx,
): Promise<CommandResult<WorkbenchCommand>> {
  if (!isWorkbenchCommand(call.command)) {
    throw new AppError("input.invalid", `未知命令：${String(call.command)}`, {
      command: String(call.command),
    });
  }
  return run(call.command, call.input, ctx);
}
