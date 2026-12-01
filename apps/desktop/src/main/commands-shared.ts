import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import type { LockService } from "@zhizhang/core/lock";
import type { CommandInput, CommandResult, WorkbenchCommand } from "@zhizhang/workbench/contract";
import type { WorkspaceRoots } from "../shared/views.js";
import type { ProfileDirs } from "./commands-profiles.js";
import type { WorkflowService } from "./workflow.js";

export interface CommandCtx {
  clock: Clock;
  locks: LockService;
  /** 把输入路径约束在写作文件夹内，返回规范化的绝对路径。 */
  inside(target: string): string;
  /** 可选的宿主导出沙箱目录（如 Web 模式的 stateRoot/exports）。 */
  exportDir?: string;
  roots(): WorkspaceRoots;
  profiles: ProfileDirs;
  workflow: Pick<WorkflowService, "startAndWait">;
  log?(event: string, data: Record<string, unknown>): void;
}

export type CommandHandler<K extends WorkbenchCommand> = (
  input: CommandInput<K>,
  ctx: CommandCtx,
) => Promise<CommandResult<K>>;

export type CommandGroup<P extends string> = Extract<WorkbenchCommand, `${P}.${string}`>;

const WINDOWS_RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function safeId(value: string, field: string): string {
  if (!/^[\w\u4e00-\u9fff-]{1,80}$/.test(value)) {
    throw new AppError("input.invalid", `${field} 只能包含字母、数字、汉字、下划线与连字符`, {
      field,
    });
  }
  if (WINDOWS_RESERVED_NAMES.test(value)) {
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
  if (WINDOWS_RESERVED_NAMES.test(name)) {
    throw new AppError("input.invalid", "书名不能使用系统保留名称", { field: "title" });
  }
  return name;
}

function isWithinDir(baseDir: string, target: string): boolean {
  const b =
    process.platform === "win32" ? path.resolve(baseDir).toLowerCase() : path.resolve(baseDir);
  const t =
    process.platform === "win32" ? path.resolve(target).toLowerCase() : path.resolve(target);
  const rel = path.relative(b, t);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function assertOutPath(
  outPath: string,
  ext: string,
  ctx?: Pick<CommandCtx, "inside" | "exportDir">,
): string {
  const resolved = path.resolve(outPath);
  if (!path.isAbsolute(outPath) || path.extname(resolved).toLowerCase() !== `.${ext}`) {
    throw new AppError("input.invalid", `导出路径须为 .${ext} 文件的绝对路径`, {
      field: "outPath",
    });
  }
  if (!ctx) return resolved;
  if (ctx.exportDir && isWithinDir(ctx.exportDir, resolved)) return resolved;
  return ctx.inside(resolved);
}
