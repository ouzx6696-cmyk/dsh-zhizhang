import type { ModeAgentSpec } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import { fanqieModule } from "@zhizhang/fanqie";
import { toutiaoModule } from "@zhizhang/toutiao";
import type { Mode } from "../shared/views.js";

const MODULES: { readonly [M in Mode]: ModeAgentSpec<M> } = {
  fanqie: fanqieModule,
  toutiao: toutiaoModule,
};

export function isMode(value: string): value is Mode {
  return value === "fanqie" || value === "toutiao";
}

/** ModeAgentSpec 注册表：各模式工具、子代理与冻结锚点均从此处查表。 */
export const ModeRegistry = {
  get(mode: string): ModeAgentSpec {
    if (!isMode(mode)) {
      throw new AppError("input.invalid", `不支持的写作模式：${mode}`, { mode });
    }
    return MODULES[mode];
  },
  list(): readonly ModeAgentSpec[] {
    return Object.values(MODULES);
  },
};
