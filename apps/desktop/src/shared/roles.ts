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

/** 浏览器安全的路径比较键：统一斜杠、去尾部斜杠、Windows 盘符/UNC 路径转小写。 */
export function normalizePathCompareKey(p: string): string {
  const trimmed = p.trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  const unc = trimmed.startsWith("//");
  const collapsed = unc
    ? `//${trimmed.slice(2).replace(/\/+/g, "/")}`
    : trimmed.replace(/\/+/g, "/");
  const stripped =
    collapsed.length > 1 && !/^[a-zA-Z]:\/$/.test(collapsed)
      ? collapsed.replace(/\/+$/, "")
      : collapsed;
  return /^[a-zA-Z]:(?:\/|$)/.test(stripped) || unc ? stripped.toLowerCase() : stripped;
}
