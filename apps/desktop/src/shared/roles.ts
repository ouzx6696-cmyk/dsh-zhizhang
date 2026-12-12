/** 档位绑定回落（纯函数，无解析器依赖：渲染层入口只带这一小段）。 */
import type { ModelTier, RoleBinding, RoleBindings } from "./settings.js";

/** 按档位取绑定：fast 缺省时自动回落到 primary。 */
export function bindingFor(roles: RoleBindings, tier: ModelTier): RoleBinding | undefined {
  if (tier === "fast") return roles.fast ?? roles.primary;
  return roles.primary;
}

export function modelDestination(
  models: {
    roles: RoleBindings;
    connections: readonly { id: string; provider: string; baseUrl: string }[];
  },
  tier: ModelTier,
) {
  const role = bindingFor(models.roles, tier);
  const connection = models.connections.find((c) => c.id === role?.connection);
  return JSON.stringify([role?.connection, role?.model, connection?.provider, connection?.baseUrl]);
}
