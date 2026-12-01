/**
 * 唯一的 PI SDK 边界：
 *  - ModelPort（流水线阶段调用）：共享 ModelRuntime 的 streamSimple，支持会话亲和与 Prompt Caching；
 *  - AssistantPort（助手会话）：流式输出正文 + 思考链，并经 validateToolArguments 纠偏工具参数；
 *  - 连接测试、PI 内置模型目录与配置变更后的运行时缓存失效。
 * PI 的类型不出本文件；SDK 自带重试一律关闭（maxRetries: 0），由 ModelGateway / SessionManager 统一退避。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  getSupportedThinkingLevels,
  InMemoryModelsStore,
  isContextOverflow,
  isRecoverableLength,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type Tool,
} from "@earendil-works/pi-ai";
import { AppError, classify } from "@zhizhang/core/errors";
import type { ModelAnswer, ModelPort, ModelRequest, StreamEvent } from "@zhizhang/core/model";
import type { ModelCatalogView, ModelTestResult } from "../shared/views.js";
import {
  configureSystemProxy,
  providerIdFor,
  reasoningOf,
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

const catalogStore = new InMemoryModelsStore();

const runtimesByAuth = new Map<string, Promise<ModelRuntime>>();

/** 配置变更或密钥轮换后主动失效共享的 PI ModelRuntime，确保新参数立即生效。 */
export function invalidatePiRuntime(authPath?: string): void {
  if (authPath) runtimesByAuth.delete(authPath);
  else runtimesByAuth.clear();
}

function getRuntime(authPath: string): Promise<ModelRuntime> {
  const hit = runtimesByAuth.get(authPath);
  if (hit) return hit;
  const pending = (async () => {
    await configureSystemProxy();
    return ModelRuntime.create({
      authPath,
      modelsPath: null,
      modelsStore: catalogStore,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
  })();
  runtimesByAuth.set(authPath, pending);
  pending.catch(() => {
    if (runtimesByAuth.get(authPath) === pending) runtimesByAuth.delete(authPath);
  });
  return pending;
}

async function resolveRuntimeModel(
  conn: ResolvedConnection,
  modelId: string,
  authPath: string,
): Promise<{ runtime: ModelRuntime; model: Model<Api> }> {
  const runtime = await getRuntime(authPath);
  const providerId = providerIdFor(conn, modelId);
  const existing = runtime.getModel(providerId, modelId);
  if (existing) return { runtime, model: existing };
  const catalog = runtime.getModel(resolvePiProviderId(conn.provider), modelId);
  runtime.registerProvider(providerId, {
    baseUrl: conn.baseUrl,
    apiKey: conn.keyless ? "local" : conn.apiKey,
    api: conn.api,
    models: [
      {
        ...catalog,
        id: modelId,
        name: modelId,
        api: conn.api,
        baseUrl: conn.baseUrl,
        reasoning: catalog?.reasoning ?? false,
        input: ["text"],
        cost: catalog?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: conn.contextWindow,
        maxTokens: conn.maxTokens,
      },
    ],
  });
  const model = runtime.getModel(providerId, modelId);
  if (!model)
    throw new AppError("model.unavailable", `模型配置未生效：${modelId}`, { model: modelId });
  return { runtime, model };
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
    if (options.validateEndpoint) await options.validateEndpoint(conn.baseUrl);
    const { runtime, model } = await resolveRuntimeModel(conn, modelId, options.authPath);
    const context = buildContext(model);
    const preset = options.defaults?.(connectionId, modelId);
    const temperature = params.temperature ?? preset?.temperature;
    const reasoning = reasoningOf(params.thinking ?? preset?.thinking);
    try {
      const stream = runtime.streamSimple(model, context, {
        signal,
        maxRetries: 0,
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
    }
  }

  return {
    async stream(
      req: ModelRequest,
      signal: AbortSignal,
      on: (e: StreamEvent) => void,
    ): Promise<ModelAnswer> {
      const { message, model } = await run(
        req.connection,
        req.model,
        () => ({
          systemPrompt: req.system,
          messages: [{ role: "user", content: req.user, timestamp: now() }],
        }),
        {
          maxOutput: req.maxOutput,
          thinking: req.thinking,
          temperature: req.temperature,
          sessionId: req.sessionId,
          cacheRetention: req.cacheRetention,
        },
        signal,
        (event) => {
          if (event.type === "text_delta") on({ type: "delta", text: event.delta });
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
  _authPath: string,
  clock: { now(): number },
  validateEndpoint?: (baseUrl: string) => Promise<unknown>,
): Promise<ModelTestResult> {
  const tempAuthDir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-pitest-"));
  const tempAuthPath = path.join(tempAuthDir, `${randomUUID()}.json`);
  const ports = createPiPorts({
    authPath: tempAuthPath,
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
  } finally {
    invalidatePiRuntime(tempAuthPath);
    await fs.rm(tempAuthDir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { latencyMs: clock.now() - started, model: modelId };
}

export async function piModelCatalog(
  conn: ResolvedConnection,
  _modelId: string,
  authPath: string,
): Promise<ModelCatalogView> {
  const runtime = await getRuntime(authPath);
  const provider = resolvePiProviderId(conn.provider);
  return {
    source: "pi",
    models: runtime.getModels(provider).map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      reasoning: m.reasoning && getSupportedThinkingLevels(m).length > 1,
    })),
  };
}
