/**
 * 统一的模型单轮执行器（供 Lead Agent、专家子代理与压缩摘要共用）：
 *  - 在 gateway().session() 拿到并发槽位之后再启动 Watchdog，避免排队期间耗尽首包超时；
 *  - 统一处理瞬态重试、流重置（onReset）与 model.stalled 映射；
 *  - 统一口径计算总 Token（含 cachedInput + cacheWrite）与费用（用户自定义费率优先于 PI 美元目录）。
 */
import { contextTokens } from "./projection.js";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  calculateCost,
  createWatchdog,
  withRetry,
  type ConcurrencyLimiter,
  type ModelPrice,
  type TokenUsage,
} from "@zhizhang/core/model";
import type {
  AssistantPort,
  AssistantTurnAnswer,
  AssistantTurnEvent,
  AssistantTurnRequest,
} from "./types.js";

export interface RoundInvokeOptions {
  clock: Clock;
  limiter: ConcurrencyLimiter;
  port: AssistantPort;
  scope: string;
  request: AssistantTurnRequest;
  contextWindow?: number;
  signal: AbortSignal;
  jitter?: number;
  stallMessage?: string;
  onStart?: () => void;
  onDelta?: (event: AssistantTurnEvent) => void;
  onReset?: () => void;
}

export async function runAssistantRound(opts: RoundInvokeOptions): Promise<AssistantTurnAnswer> {
  const request = {
    ...opts.request,
    messages: opts.request.messages.map((message) => {
      if (message.role === "summary" && message.pendingCards) {
        const { pendingCards: _cards, ...rest } = message;
        return rest;
      }
      if (message.role !== "tool" || !message.hostText) return message;
      const { hostText: _host, ...rest } = message;
      return rest;
    }),
  };
  if (opts.contextWindow) {
    const used = contextTokens(request.system, request.messages, request.tools, request.model);
    const available = opts.contextWindow - used - 128 - 8 * request.messages.length;
    if (available < Math.min(128, request.maxOutput ?? 128))
      throw new AppError(
        "model.context_overflow",
        "当前上下文不足，请缩小检索范围、压缩历史或使用更大的模型窗口",
        { used, contextWindow: opts.contextWindow },
      );
    request.maxOutput = Math.min(available, request.maxOutput ?? available);
  }
  return withRetry(
    async () => {
      opts.onStart?.();
      return await opts.limiter.run(
        `session:${opts.scope}`,
        async () => {
          opts.signal.throwIfAborted();
          const watchdog = createWatchdog(opts.signal);
          try {
            return await opts.port.turn(request, watchdog.signal, (ev) => {
              watchdog.poke();
              opts.onDelta?.(ev);
            });
          } catch (err) {
            if (watchdog.signal.aborted && !opts.signal.aborted) {
              const reason: unknown = watchdog.signal.reason;
              throw reason instanceof AppError
                ? reason
                : new AppError("model.stalled", opts.stallMessage ?? "模型流式响应超时");
            }
            throw err;
          } finally {
            watchdog.dispose();
          }
        },
        opts.signal,
      );
    },
    opts.clock,
    opts.signal,
    opts.jitter ?? 0.2,
    opts.onReset,
  );
}

/** 统一总 Token 口径：未命中输入 + 命中缓存输入 + 缓存写入 + 输出。 */
export function totalUsageTokens(usage: TokenUsage): number {
  return usage.input + (usage.cachedInput ?? 0) + (usage.cacheWrite ?? 0) + usage.output;
}

/** 用户显式配置了连接费率时优先按自定义费率核算，否则回退 PI 目录美元估算。 */
export function resolveTurnCost(
  answer: Pick<AssistantTurnAnswer, "usage" | "cost">,
  price?: ModelPrice,
): number | null {
  if (price) return calculateCost(answer.usage, price);
  return answer.cost;
}
