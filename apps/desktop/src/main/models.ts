/**
 * 模型接线（两档精简版）：
 *  - 主模型（primary）与可选轻快模型（fast，缺省自动回落 primary）；
 *  - 构造 ModelGateway（端口由 PI 适配器实现），默认 cacheRetention = "long"；
 *  - 连接测试与模型目录。设置变更后由组合根调用 rebuild 重建网关。
 */
import { normalizePathKey } from "@zhizhang/core/fs";
import { modelDestination, normalizePathCompareKey } from "../shared/roles.js";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { createConcurrencyLimiter, type ConcurrencyLimiter } from "@zhizhang/core/model";
import {
  bindingFor,
  MODEL_TIERS,
  type ConnectionInput,
  type ModelTier,
} from "../shared/settings.js";
import type { ModelCatalogView, ModelTestInput, ModelTestResult } from "../shared/views.js";
import type { ModelCatalogRequest } from "../shared/ipc.js";
import type { AgentBinding, AssistantPort } from "@zhizhang/agent";
import {
  createPiPorts,
  invalidatePiRuntime,
  piModelCatalog,
  testPiConnection,
  type ResolvedConnection,
} from "../session/pi-adapter.js";
import { assertPublicEndpoint, createPinnedPublicFetch } from "../network.js";
import type { LookupAddress } from "node:dns";
import type { ConfigService } from "./services/config.js";

export function isLocalModel(baseUrl: string) {
  const host = new URL(baseUrl).hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "[::1]" ||
    (/^127\./.test(host) && /^\d+\.\d+\.\d+\.\d+$/.test(host))
  );
}
const NOT_CONFIGURED = "请先在设置里配置主模型连接";

export function resolveConnection(
  config: ConfigService,
  id: string,
  draft?: ConnectionInput,
): ResolvedConnection {
  if (draft) {
    const storedConn = config.settings().models.connections.find((c) => c.id === draft.id);
    if (draft.apiKey !== undefined) {
      return { ...draft, apiKey: draft.apiKey };
    }
    if (storedConn) {
      let sameOrigin: boolean;
      try {
        sameOrigin = new URL(draft.baseUrl).origin === new URL(storedConn.baseUrl).origin;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin || draft.provider !== storedConn.provider) {
        throw new AppError("model.auth", "修改连接服务商或接口域名后，请重新填写 API Key", {
          connection: draft.id,
        });
      }
    }
    const apiKey = storedConn ? config.apiKey(draft.id) : "";
    return { ...draft, apiKey };
  }
  const conn = config.connection(id);
  return { ...conn, apiKey: config.apiKey(id) };
}

export interface ModelServices {
  limiter(): ConcurrencyLimiter;
  port(): AssistantPort;
  rebuild(): void;
  bindingForTier(tier: ModelTier, targetPath?: string): AgentBinding;
  test(input: ModelTestInput): Promise<ModelTestResult>;
  catalog(request: ModelCatalogRequest): Promise<ModelCatalogView>;
}

export function createModelServices(deps: {
  config: ConfigService;
  clock: Clock;
  allowPrivateEndpoints?: boolean;
}): ModelServices {
  const { config } = deps;
  const allowPrivate = deps.allowPrivateEndpoints ?? true;
  const validateEndpoint = allowPrivate ? undefined : assertPublicEndpoint;
  const ports = createPiPorts({
    validateEndpoint,
    resolve(id) {
      if (!config.settings().models.connections.some((c) => c.id === id)) {
        throw new AppError("model.auth", NOT_CONFIGURED, { connection: id });
      }
      return resolveConnection(config, id);
    },
    defaults(connection, model) {
      const roles = config.settings().models.roles;
      const hit = MODEL_TIERS.map((tier) => roles[tier]).find(
        (b) => b !== undefined && b.connection === connection && b.model === model,
      );
      return hit ? { thinking: hit.thinking, temperature: hit.temperature } : undefined;
    },
  });

  function build(): ConcurrencyLimiter {
    const settings = config.settings();
    return createConcurrencyLimiter({
      globalConcurrency: settings.engine.concurrency.global,
      perRunConcurrency: settings.engine.concurrency.perRun,
    });
  }

  let limiter = build();

  return {
    limiter: () => limiter,
    port: () => ports,
    rebuild() {
      invalidatePiRuntime();
      limiter = build();
    },
    bindingForTier(tier: ModelTier, targetPath?: string) {
      const settings = config.settings();
      let binding = bindingFor(settings.models.roles, tier);
      const primary = settings.models.roles.primary;
      const targetKey = targetPath ? normalizePathKey(targetPath) : "";
      const targetCompareKey = targetPath ? normalizePathCompareKey(targetPath) : "";
      const rule = targetPath
        ? settings.engine.modelPolicies?.find(
            (p) =>
              normalizePathKey(p.path) === targetKey ||
              (targetCompareKey !== "" && normalizePathCompareKey(p.path) === targetCompareKey),
          )
        : undefined;
      if (rule?.policy === "primary") binding = primary;
      if (
        rule?.policy === "local" &&
        (!primary || !isLocalModel(config.connection(primary.connection).baseUrl))
      )
        throw new AppError("gate.denied", "本作品仅允许本机模型，请选择本机主模型");
      if (
        rule?.policy === "allowed" &&
        (rule.primary !== modelDestination(settings.models, "primary") ||
          rule.fast !== modelDestination(settings.models, "fast"))
      )
        throw new AppError(
          "gate.denied",
          "本作品允许的模型或服务地址已变化，请在引擎设置中重新选择",
        );
      if (
        rule?.policy !== "allowed" &&
        tier === "fast" &&
        primary &&
        binding &&
        primary.connection !== binding.connection &&
        isLocalModel(config.connection(primary.connection).baseUrl) &&
        !isLocalModel(config.connection(binding.connection).baseUrl)
      )
        binding = primary;
      if (!binding) throw new AppError("model.auth", NOT_CONFIGURED, { tier });
      const conn = config.connection(binding.connection);
      return {
        connection: binding.connection,
        model: binding.model,
        contextWindow: conn.contextWindow,
        maxTokens: conn.maxTokens,
        cacheRetention: settings.engine.cacheRetention ?? "long",
        ...(binding.thinking ? { thinking: binding.thinking } : {}),
        ...(binding.temperature !== undefined ? { temperature: binding.temperature } : {}),
        ...(conn.price ? { price: conn.price } : {}),
      };
    },
    async test(input) {
      const conn = resolveConnection(config, input.connectionId, input.draft);
      if (!conn.keyless && !conn.apiKey) {
        throw new AppError("model.auth", "请先填写 API Key", { connection: conn.id });
      }
      return testPiConnection(conn, input.model, deps.clock, validateEndpoint);
    },
    async catalog(request) {
      const conn = resolveConnection(config, request.connectionId, request.draft);
      if (request.source === "pi") {
        return piModelCatalog(conn);
      }
      const pinnedAddress = validateEndpoint ? await validateEndpoint(conn.baseUrl) : undefined;
      return endpointCatalog(conn, pinnedAddress);
    },
  };
}

/** 读取 OpenAI 兼容端点的 /models 列表（仅模型 id；作者主动点“读取端点模型”时才发请求）。 */
async function endpointCatalog(
  conn: ResolvedConnection,
  pinnedAddress?: LookupAddress,
): Promise<ModelCatalogView> {
  if (conn.api !== "openai-completions" && conn.api !== "openai-responses") {
    throw new AppError("input.invalid", "该接口类型不支持读取端点模型列表，请手填模型 id", {
      api: conn.api,
    });
  }
  const pinned = pinnedAddress
    ? createPinnedPublicFetch(pinnedAddress, new URL(conn.baseUrl).origin)
    : undefined;
  try {
    const requestFetch = pinned?.fetch ?? fetch;
    const response = await requestFetch(`${conn.baseUrl.replace(/\/$/, "")}/models`, {
      headers: conn.apiKey ? { Authorization: `Bearer ${conn.apiKey}` } : {},
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new AppError("model.auth", `端点拒绝访问（${response.status}）`, {
        status: response.status,
      });
    }
    if (!response.ok) {
      throw new AppError("model.unavailable", `模型列表请求失败（${response.status}）`, {
        status: response.status,
      });
    }
    const body: unknown = await response.json();
    const data = typeof body === "object" && body !== null ? Reflect.get(body, "data") : undefined;
    if (!Array.isArray(data))
      throw new AppError("model.output_invalid", "模型列表响应缺少 data 数组");
    const models = data
      .map((item: unknown) =>
        typeof item === "object" && item !== null ? Reflect.get(item, "id") : undefined,
      )
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map((value) => ({ id: value, name: value }));
    return { source: "endpoint", models };
  } finally {
    pinned?.close();
  }
}
