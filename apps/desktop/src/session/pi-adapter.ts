/**
 * 唯一的 PI SDK 边界：
 *  - ModelPort（统一模型流式调用）：直接调用 @earendil-works/pi-ai 的 streamSimple，支持会话亲和与 Prompt Caching；
 *  - AssistantPort（助手会话）：流式输出正文 + 思考链，并经 validateToolArguments 纠偏工具参数；
 *  - 连接测试、PI 内置模型目录与配置变更后的模型缓存失效。
 * PI 的类型不出本文件；SDK 自带重试一律关闭（maxRetries: 0），由 ModelGateway / SessionManager 统一退避。
 */
import {
  getSupportedThinkingLevels,
  isContextOverflow,
  isRecoverableLength,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type MutableModels,
  type Tool,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { LookupAddress } from "node:dns";
import { AppError, classify } from "@zhizhang/core/errors";
import type { ModelAnswer, ModelPort, ModelRequest, StreamEvent } from "@zhizhang/core/model";
import { createPinnedPublicFetch } from "../network.js";
import type { ModelCatalogView, ModelTestResult } from "../shared/views.js";
import {
  configureSystemProxy,
  providerIdFor,
  reasoningOf,
  shouldEnableReasoning,
  type PiPortOptions,
  type ResolvedConnection,
  type RunParams,
} from "./pi-helpers.js";
import {
  answerError,
  costOf,
  textOf,
  thinkingOf,
  toolCallsOf,
  toPiMessages,
  usageOf,
} from "./pi-messages.js";
import { resolvePiProviderId } from "./transcript.js";
import type { AssistantPort, AssistantTurnAnswer, AssistantTurnEvent } from "./types.js";

export type { PiPortOptions, ResolvedConnection } from "./pi-helpers.js";

let catalogModels: MutableModels | undefined;
const resolvedModelCache = new Map<string, Model<Api>>();

function getCatalog(): MutableModels {
  if (!catalogModels) catalogModels = builtinModels();
  return catalogModels;
}

/** 配置变更或密钥轮换后主动失效缓存的 PI 模型定义，确保新参数立即生效。 */
export function invalidatePiRuntime(_authPath?: string): void {
  resolvedModelCache.clear();
}

function resolveRuntimeModel(
  conn: ResolvedConnection,
  modelId: string,
  thinking?: RunParams["thinking"],
): Model<Api> {
  const baseProvider = resolvePiProviderId(conn.provider);
  const rawCatalog = getCatalog().getModel(baseProvider, modelId);
  const reasoningEnabled = shouldEnableReasoning(modelId, rawCatalog?.reasoning, thinking);
  const cacheKey = `${providerIdFor(conn, modelId, reasoningEnabled)}\0${modelId}`;
  const cached = resolvedModelCache.get(cacheKey);
  if (cached) return cached;

  const isCustomAnthropicRelay =
    baseProvider === "anthropic" &&
    conn.api === "anthropic-messages" &&
    !conn.baseUrl.includes("anthropic.com");
  const compat = isCustomAnthropicRelay
    ? { ...(rawCatalog?.compat ?? {}), supportsLongCacheRetention: false }
    : rawCatalog?.compat;
  const model: Model<Api> = {
    ...(rawCatalog ?? {}),
    id: modelId,
    name: modelId,
    api: conn.api,
    provider: baseProvider,
    baseUrl: conn.baseUrl,
    reasoning: reasoningEnabled,
    input: ["text"],
    cost: rawCatalog?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: conn.contextWindow,
    maxTokens: conn.maxTokens,
    ...(compat ? { compat } : {}),
  };
  if (resolvedModelCache.size > 128) resolvedModelCache.clear();
  resolvedModelCache.set(cacheKey, model);
  return model;
}

function toLookupAddress(raw: unknown): LookupAddress | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const address = Reflect.get(raw, "address");
  const family = Reflect.get(raw, "family");
  if (typeof address === "string" && (family === 4 || family === 6)) {
    return { address, family };
  }
  return undefined;
}

export function createPiPorts(options: PiPortOptions): ModelPort & AssistantPort {
  const now = () => options.clock?.now() ?? Date.now();

  async function run(
    connectionId: string,
    modelId: string,
    buildContext: (model: Model<Api>) => Context,
    params: RunParams,
    signal: AbortSignal,
    onDelta: (event: AssistantTurnEvent) => void,
  ): Promise<{ message: AssistantMessage; model: Model<Api> }> {
    const conn = options.resolve(connectionId);
    if (!conn.keyless && !conn.apiKey) {
      throw new AppError("model.auth", `连接 ${conn.id} 尚未填写 API Key`, { connection: conn.id });
    }
    const validated = options.validateEndpoint
      ? toLookupAddress(await options.validateEndpoint(conn.baseUrl))
      : undefined;
    await configureSystemProxy();
    const preset = options.defaults?.(connectionId, modelId);
    const effectiveThinking = params.thinking ?? preset?.thinking;
    const model = resolveRuntimeModel(conn, modelId, effectiveThinking);
    const context = buildContext(model);
    const temperature = params.temperature ?? preset?.temperature;
    const reasoning = reasoningOf(effectiveThinking);
    const canPinFetch = model.api !== "google-generative-ai" && model.api !== "google-vertex";
    const pinned =
      validated && canPinFetch
        ? createPinnedPublicFetch(validated, new URL(conn.baseUrl).origin)
        : undefined;
    try {
      const stream = streamSimple(model, context, {
        apiKey: conn.keyless ? "local" : conn.apiKey,
        signal,
        maxRetries: 0,
        ...(pinned ? { fetch: pinned.fetch } : {}),
        ...(params.maxOutput ? { maxTokens: params.maxOutput } : {}),
        ...(temperature !== undefined ? { temperature } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.cacheRetention ? { cacheRetention: params.cacheRetention } : {}),
      });
      for await (const event of stream) {
        if (event.type === "text_delta") onDelta({ type: "text_delta", delta: event.delta });
        else if (event.type === "thinking_delta")
          onDelta({ type: "thinking_delta", delta: event.delta });
        else if (event.type === "toolcall_end")
          onDelta({ type: "tool_call", name: event.toolCall.name });
        else if (
          event.type === "start" ||
          event.type === "toolcall_start" ||
          event.type === "toolcall_delta"
        ) {
          onDelta({ type: "activity" });
        }
      }
      const message = await stream.result();
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        throw answerError(message, conn.contextWindow);
      }
      if (isContextOverflow(message, conn.contextWindow)) {
        throw new AppError("model.context_overflow", message.errorMessage || "上下文超出模型窗口");
      }
      if (
        message.stopReason === "length" &&
        isRecoverableLength(message, params.maxOutput ?? conn.maxTokens)
      ) {
        throw new AppError("model.context_overflow", "输出受上下文长度截断，需压缩上下文后重试");
      }
      return { message, model };
    } catch (err) {
      if (signal.aborted) throw new AppError("run.stopped", "模型请求已取消");
      throw classify(err, { provider: true });
    } finally {
      pinned?.close();
    }
  }

  return {
    async stream(
      req: ModelRequest,
      signal: AbortSignal,
      on: (e: StreamEvent) => void,
    ): Promise<ModelAnswer> {
      // JSON 格式约束追加在 user 尾部，保持 system 前缀在不同阶段间字节稳定以命中 Prompt Cache
      const needJsonReminder =
        req.json && !req.system.includes("JSON") && !req.user.includes("JSON");
      const userContent = needJsonReminder
        ? `${req.user}\n\n请只输出合法 JSON，不要包含 Markdown 代码围栏或额外说明。`.trim()
        : req.user;
      const { message, model } = await run(
        req.connection,
        req.model,
        () => ({
          systemPrompt: req.system,
          messages: [{ role: "user", content: userContent, timestamp: now() }],
        }),
        {
          maxOutput: req.maxOutput,
          thinking: req.thinking,
          temperature: req.temperature,
          json: req.json,
          sessionId: req.sessionId,
          cacheRetention: req.cacheRetention,
        },
        signal,
        (event) => {
          if (event.type === "text_delta") on({ type: "delta", text: event.delta });
          else if (event.type === "thinking_delta") on({ type: "thinking", text: event.delta });
        },
      );
      on({ type: "done" });
      return { text: textOf(message), usage: usageOf(message), cost: costOf(message, model) };
    },

    async turn(request, signal, on): Promise<AssistantTurnAnswer> {
      const tools: Tool[] = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }));
      const { message, model } = await run(
        request.connection,
        request.model,
        (resolvedModel) => ({
          systemPrompt: request.system,
          messages: toPiMessages(request.messages, request, resolvedModel),
          tools,
        }),
        {
          maxOutput: request.maxOutput,
          thinking: request.thinking,
          temperature: request.temperature,
          sessionId: request.sessionId,
          cacheRetention: request.cacheRetention,
        },
        signal,
        on,
      );
      const thinking = thinkingOf(message);
      return {
        text: textOf(message),
        ...(thinking ? { thinking } : {}),
        toolCalls: toolCallsOf(message, tools),
        usage: usageOf(message),
        cost: costOf(message, model),
        raw: message,
      };
    },
  };
}

const TEST_CONNECTION_TIMEOUT_MS = 15_000;

export async function testPiConnection(
  conn: ResolvedConnection,
  modelId: string,
  authPath: string,
  clock: { now(): number },
  validateEndpoint?: (baseUrl: string) => Promise<unknown>,
): Promise<ModelTestResult> {
  const ports = createPiPorts({
    authPath,
    clock,
    resolve: () => conn,
    validateEndpoint,
  });
  const started = clock.now();
  const timeoutSignal = AbortSignal.timeout(TEST_CONNECTION_TIMEOUT_MS);
  try {
    await ports.stream(
      { connection: conn.id, model: modelId, system: "", user: "请只回答 OK", maxOutput: 32 },
      timeoutSignal,
      () => undefined,
    );
  } catch (err) {
    if (timeoutSignal.aborted) {
      throw new AppError("network.proxy", "模型连接测试超时（15 秒），请检查网络或接口地址");
    }
    throw err;
  }
  return { latencyMs: clock.now() - started, model: modelId };
}

export async function piModelCatalog(
  conn: ResolvedConnection,
  _modelId: string,
  _authPath: string,
): Promise<ModelCatalogView> {
  const provider = resolvePiProviderId(conn.provider);
  return {
    source: "pi",
    models: getCatalog()
      .getModels(provider)
      .map((m) => ({
        id: m.id,
        name: m.name,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        reasoning: m.reasoning && getSupportedThinkingLevels(m).length > 1,
      })),
  };
}
