/** 档位绑定回落（纯函数，无解析器依赖：渲染层入口只带这一小段）。 */
import type { ModelTier, RoleBinding, RoleBindings } from "./settings.js";

/** 按档位取绑定：fast 缺省时自动回落到 primary。 */
export function bindingFor(roles: RoleBindings, tier: ModelTier): RoleBinding | undefined {
  if (tier === "fast") return roles.fast ?? roles.primary;
  return roles.primary;
}
