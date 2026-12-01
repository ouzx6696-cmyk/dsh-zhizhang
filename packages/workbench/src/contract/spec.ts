import { str, type Parser } from "@zhizhang/core/schema";

export type CommandAccess = "read" | "write";
export type CommandRefreshScope =
  "rows" | "chapter" | "bible" | "article" | "draft" | "profiles" | "library";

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

export const idField = str({ min: 1, max: 200 });
export const pathField = str({ min: 1, max: 1000 });
