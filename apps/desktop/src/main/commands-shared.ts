import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import type { LockService } from "@zhizhang/core/lock";
import { isWindowsReservedName } from "@zhizhang/core/text";
import type { CommandInput, CommandResult, WorkbenchCommand } from "../shared/contract/index.js";
import type { WorkspaceRoots } from "../shared/views.js";
import type { SkillDirs } from "./commands-skills.js";

export interface CommandCtx {
  host?: Pick<import("./platform.js").HostPlatform, "kind" | "pickDirectory" | "pickSave">;
  models?: import("./models.js").ModelServices;
  clock: Clock;
  locks: LockService;
  /** 把输入路径约束在写作文件夹内，返回规范化的绝对路径。 */
  inside(target: string): string;
  /** 当前工作区是否处于只读模式（跳过 SQLite 写入）。 */
  readonly?(): boolean;
  captureWriteLease?(): <T>(task: () => Promise<T>) => Promise<T>;
  roots(): WorkspaceRoots;
  skills: SkillDirs;
  log?(event: string, data: Record<string, unknown>): void;
}

export type CommandHandler<K extends WorkbenchCommand> = (
  input: CommandInput<K>,
  ctx: CommandCtx,
) => Promise<CommandResult<K>>;

export type CommandGroup<P extends string> = Extract<WorkbenchCommand, `${P}.${string}`>;

export function safeId(value: string, field: string): string {
  if (!/^[\w\u4e00-\u9fff-]{1,80}$/.test(value)) {
    throw new AppError("input.invalid", `${field} 只能包含字母、数字、汉字、下划线与连字符`, {
      field,
    });
  }
  if (isWindowsReservedName(value)) {
    throw new AppError("input.invalid", `${field} 不能使用系统保留名称`, { field });
  }
  return value;
}

/** 书名转目录名：去掉文件系统保留字符，保留汉字。 */
export function workDirName(title: string): string {
  const withoutControl = Array.from(title, (ch) => (ch.charCodeAt(0) < 0x20 ? "" : ch)).join("");
  const name = withoutControl
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "");
  if (!name) throw new AppError("input.invalid", "书名不能只包含特殊字符", { field: "title" });
  if (isWindowsReservedName(name)) {
    throw new AppError("input.invalid", "书名不能使用系统保留名称", { field: "title" });
  }
  return name;
}
