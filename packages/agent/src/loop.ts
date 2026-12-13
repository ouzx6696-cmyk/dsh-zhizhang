/**
 * 统一的 Agent 多轮执行核（Lead Agent 与专家子代理共用）：
 *  - 多轮推理 + 只读并发/写串行工具批处理；
 *  - 重复/震荡调用早期熔断（loopGuard）与可选外部纠偏恢复；
 *  - 收尾轮（wrap-up）严禁清空 tools，防止破坏供应商侧 KV-Cache 工具前缀。
 */
import type { ToolCtx, ToolDefinition } from "@zhizhang/core/tool";
import {
  advanceLoopGuard,
  createLoopGuardState,
  executeToolBatch,
  type ToolOutcome,
} from "./tools.js";
import type { AgentToolCall, AssistantTurnAnswer } from "./types.js";

export interface AgentLoopOptions {
  maxRounds: number;
  signal: AbortSignal;
  tools: readonly ToolDefinition[];
  toolCtx: ToolCtx;
  beforeRound?(round: number): Promise<void>;
  invokeRound(round: number): Promise<AssistantTurnAnswer>;
  onAnswer(answer: AssistantTurnAnswer): Promise<void> | void;
  shouldContinueWithoutTools?(): Promise<boolean> | boolean;
  onBatchStart?(names: string[]): void;
  onToolStart?(call: AgentToolCall): void;
  onToolEnd(call: AgentToolCall, outcome: ToolOutcome): void;
  afterToolBatch?(): Promise<{ resetLoopGuard: boolean }> | { resetLoopGuard: boolean };
  appendWrapUpMessage(loopBroken: boolean): Promise<void> | void;
  invokeWrapUpRound(): Promise<AssistantTurnAnswer>;
  onWrapUpAnswer(answer: AssistantTurnAnswer, loopBroken: boolean): Promise<void> | void;
}

export async function runAgentLoop(opts: AgentLoopOptions): Promise<void> {
  let completedNormally = false;
  let loopBroken = false;
  let loopGuard = createLoopGuardState();

  for (let round = 0; round < opts.maxRounds; round++) {
    opts.signal.throwIfAborted();
    if (opts.beforeRound) await opts.beforeRound(round);
    opts.signal.throwIfAborted();
    const answer = await opts.invokeRound(round);
    opts.signal.throwIfAborted();
    await opts.onAnswer(answer);
    opts.signal.throwIfAborted();

    if (answer.toolCalls.length === 0) {
      if (opts.shouldContinueWithoutTools && (await opts.shouldContinueWithoutTools())) {
        loopGuard = createLoopGuardState();
        opts.signal.throwIfAborted();
        continue;
      }
      opts.signal.throwIfAborted();
      completedNormally = true;
      break;
    }

    const roundErrors: boolean[] = [];
    await executeToolBatch(opts.tools, answer.toolCalls, opts.toolCtx, {
      onBatchStart(names) {
        opts.onBatchStart?.(names);
      },
      onToolStart(call) {
        opts.onToolStart?.(call);
      },
      onToolEnd(call, outcome) {
        roundErrors.push(outcome.isError);
        opts.onToolEnd(call, outcome);
      },
    });

    const batchMeta = opts.afterToolBatch ? await opts.afterToolBatch() : { resetLoopGuard: false };
    opts.signal.throwIfAborted();

    if (batchMeta.resetLoopGuard) {
      loopGuard = createLoopGuardState();
    } else {
      const nextGuard = advanceLoopGuard(loopGuard, answer.toolCalls, roundErrors);
      loopGuard = nextGuard;
      if (nextGuard.tripped) {
        loopBroken = true;
        break;
      }
    }
  }

  opts.signal.throwIfAborted();
  if (!completedNormally) {
    await opts.appendWrapUpMessage(loopBroken);
    opts.signal.throwIfAborted();
    const closing = await opts.invokeWrapUpRound();
    opts.signal.throwIfAborted();
    await opts.onWrapUpAnswer(closing, loopBroken);
    opts.signal.throwIfAborted();
  }
}
