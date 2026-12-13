/** 档位绑定回落（纯函数，无解析器依赖：渲染层入口只带这一小段）。 */
import type { EngineSettings, ModelTier, RoleBinding, RoleBindings } from "./settings.js";

/** 按档位取绑定：fast 缺省时自动回落到 primary。 */
export function bindingFor(roles: RoleBindings, tier: ModelTier): RoleBinding | undefined {
  if (tier === "fast") return roles.fast ?? roles.primary;
  return roles.primary;
}

type RoutingModels = {
  roles: RoleBindings;
  connections: readonly { id: string; provider: string; baseUrl: string }[];
};
type ModelPolicy = NonNullable<EngineSettings["modelPolicies"]>[number];

export function modelDestination(models: RoutingModels, tier: ModelTier) {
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

export function policyForPath(
  policies: EngineSettings["modelPolicies"],
  path?: string,
  nativeKey?: (path: string) => string,
): ModelPolicy | undefined {
  if (!path) return undefined;
  const key = normalizePathCompareKey(path);
  const native = nativeKey?.(path);
  return policies?.find(
    (entry) =>
      (key !== "" && normalizePathCompareKey(entry.path) === key) ||
      (nativeKey && nativeKey(entry.path) === native),
  );
}

export function isLocalModel(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "[::1]" ||
      (/^127\./.test(host) && /^\d+\.\d+\.\d+\.\d+$/.test(host))
    );
  } catch {
    return false;
  }
}

export type ModelRoute =
  | {
      binding: RoleBinding;
      reason: "configured" | "primary_only" | "local_fallback" | "fast_unset";
    }
  | { binding?: undefined; reason: "expired" | "local_required" | "missing" };

/** 设置预览和服务端使用同一决策；连接凭据不进入返回值。 */
export function resolveModelRoute(
  models: RoutingModels,
  tier: ModelTier,
  rule?: ModelPolicy,
): ModelRoute {
  const primary = models.roles.primary;
  const configured = models.roles[tier];
  const connection = (role?: RoleBinding) =>
    models.connections.find((c) => c.id === role?.connection);
  const primaryLocal = isLocalModel(connection(primary)?.baseUrl ?? "");
  if (rule?.policy === "local" && !primaryLocal) return { reason: "local_required" };
  if (
    rule?.policy === "allowed" &&
    (rule.primary !== modelDestination(models, "primary") ||
      rule.fast !== modelDestination(models, "fast"))
  )
    return { reason: "expired" };
  const binding = rule?.policy === "primary" ? primary : bindingFor(models.roles, tier);
  if (!binding || !connection(binding)) return { reason: "missing" };
  if (tier === "fast") {
    if (rule?.policy === "primary") return { binding, reason: "primary_only" };
    if (!configured) return { binding, reason: "fast_unset" };
    if (
      rule?.policy !== "allowed" &&
      primary &&
      primaryLocal &&
      !isLocalModel(connection(binding)?.baseUrl ?? "")
    ) {
      return { binding: primary, reason: "local_fallback" };
    }
  }
  return { binding, reason: "configured" };
}

/** 去向只展示服务源站，不回显 URL 中的用户名、路径或查询参数。 */
export function destinationLabel(models: RoutingModels, role?: RoleBinding): string {
  if (!role) return "未配置";
  const conn = models.connections.find((c) => c.id === role.connection);
  if (!conn) return role.model + " · 缺少连接";
  try {
    return role.model + " · " + new URL(conn.baseUrl).origin;
  } catch {
    return role.model + " · 地址无效";
  }
}
