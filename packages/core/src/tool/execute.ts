import { AppError, isAppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import type { ToolCtx, ToolDefinition, ToolResult } from "./define.js";
import { assertWorkspaceWritable } from "./gates.js";

export async function executeTool<A, V extends object>(
  def: ToolDefinition<A, V>,
  rawArgs: unknown,
  ctx: ToolCtx,
): Promise<ToolResult<V>> {
  try {
    if (ctx.signal?.aborted) {
      throw new AppError("run.stopped", "请求已中止");
    }
    if (ctx.readonly && !def.readonly) {
      assertWorkspaceWritable(true);
    }
    const parsed = def.params(rawArgs, "$");
    const execute = async () => {
      if (ctx.signal?.aborted) throw new AppError("run.stopped", "请求已中止");
      return def.run(parsed, ctx);
    };
    const value =
      def.writesWorkspace && ctx.withWriteLease
        ? await ctx.withWriteLease(execute)
        : await execute();
    return { ...value, ok: true };
  } catch (err) {
    const appErr = isAppError(err) ? err : classify(err);
    if (
      appErr.spec.kind === "infra" ||
      appErr.spec.kind === "bug" ||
      appErr.code === "run.stopped"
    ) {
      throw appErr;
    }
    return {
      ok: false,
      code: appErr.code,
      message: appErr.message,
    };
  }
}
