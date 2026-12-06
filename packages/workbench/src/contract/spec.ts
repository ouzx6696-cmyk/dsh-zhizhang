import { AppError } from "@zhizhang/core/errors";
import { map, str, type Parser } from "@zhizhang/core/schema";

export type CommandAccess = "read" | "write";
export type CommandRefreshScope =
  "rows" | "chapter" | "bible" | "article" | "draft" | "skills" | "library";

export interface CommandPolicy {
  readonly access: CommandAccess;
  /** 写命令成功后广播给渲染层的刷新范围。 */
  readonly refresh?: CommandRefreshScope;
  readonly extraRefresh?: readonly CommandRefreshScope[];
}

export interface CommandSpec<
  Input = unknown,
  Result = unknown,
  Access extends CommandAccess = CommandAccess,
> {
  readonly input: Parser<Input>;
  readonly access: Access;
  readonly refresh?: CommandRefreshScope;
  readonly extraRefresh?: readonly CommandRefreshScope[];
  readonly _result?: Result;
}

/**
 * 声明单条工作台命令的唯一真源：同时定义运行时输入校验器、类型签名的入参/返回值与读写/刷新策略。
 */
export function defineCommand<Result>() {
  return <Input, Access extends CommandAccess>(spec: {
    readonly input: Parser<Input>;
    readonly access: Access;
    readonly refresh?: CommandRefreshScope;
    readonly extraRefresh?: readonly CommandRefreshScope[];
  }): CommandSpec<Input, Result, Access> => spec;
}

const UNSAFE_ID_RE = /[\\/:*?"<>|]/;
const WIN_RESERVED_ID_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const rawIdStr = str({ min: 1, max: 200 });

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 安全资源标识校验：禁止路径分隔符、控制字符、Windows 保留名、尾部点/空白及 . / .. 穿越（保留 Schema 元数据）。 */
export const idField: Parser<string> = map(rawIdStr, (value) => {
  const s = value.trim();
  if (
    !s ||
    s === "." ||
    s === ".." ||
    UNSAFE_ID_RE.test(s) ||
    /[.\s]$/.test(s) ||
    hasControlChar(s) ||
    WIN_RESERVED_ID_RE.test(s)
  ) {
    throw new AppError("input.invalid", "无效的资源标识", { value: s });
  }
  return s;
});
export const pathField = str({ min: 1, max: 1000 });
