/**
 * 子代理单分支隔离执行循环：共享 runAssistantRound（槽位后看门狗、瞬态重试与流重置）、
 * 工具批处理、子代理提案收集与收尾轮工具表保持不变。
 */
import {
  addAgentUsage,
  emptyAgentUsage,
  type AgentUsage,
  type StagedArtifactNotice,
} from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import type { ConcurrencyLimiter, ModelPrice } from "@zhizhang/core/model";
import { isRecord } from "@zhizhang/core/schema";
import type { ModelTier, ToolCtx, ToolDefinition } from "@zhizhang/core/tool";
import { resolveTurnCost, runAssistantRound } from "./round.js";
import {
  advanceLoopGuard,
  createLoopGuardState,
  executeToolBatch,
  type toolSpecs,
} from "./tools.js";
import type { AgentMessage, AssistantPort, AssistantTurnAnswer } from "./types.js";

export interface SubagentBinding {
  connection: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
  cacheRetention?: "none" | "short" | "long";
  thinking?: "off" | "low" | "high";
  temperature?: number;
  price?: ModelPrice;
}

export interface BranchRunResult {
  branchId: string;
  label: string;
  text: string;
  ok: boolean;
  usage: AgentUsage;
  artifacts: StagedArtifactNotice[];
  proposals: unknown[];
  error?: string;
}

export interface BranchExecDeps {
  clock: Clock;
  limiter(): ConcurrencyLimiter;
  port(): AssistantPort;
  nextId(prefix: string): string;
}

export interface BranchExecOptions {
  branchId: string;
  label: string;
  prompt: string;
  tier: ModelTier;
  binding: SubagentBinding;
  thinking?: SubagentBinding["thinking"];
  system: string;
  tools: readonly ToolDefinition[];
  specs: ReturnType<typeof toolSpecs>;
  maxRounds: number;
  sessionId: string;
  scope: string;
  toolCtx: ToolCtx;
  signal: AbortSignal;
  onFirstActivity?: () => void;
  onDelta?: (delta: string) => void;
  onReset?: () => void;
}

const SUBAGENT_TOOL_RESULT_SOFT_CAP = 12_000;

function extractToolProposal(text: string): unknown | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && "proposal" in parsed) {
      return parsed.proposal;
    }
  } catch {
    // 非 JSON 忽略
  }
  return undefined;
}

function capSubagentToolOutput(text: string): string {
  if (text.length <= SUBAGENT_TOOL_RESULT_SOFT_CAP) return text;
  const omitted = text.length - SUBAGENT_TOOL_RESULT_SOFT_CAP;
  return `${text.slice(0, SUBAGENT_TOOL_RESULT_SOFT_CAP)}\n…（子代理工具载荷已软裁剪 ${omitted} 字，防止触发上下文窗口溢出）`;
}

async function invokeSubagentRound(
  deps: BranchExecDeps,
  opts: BranchExecOptions,
  messages: AgentMessage[],
  onFirstEvent?: () => void,
): Promise<AssistantTurnAnswer> {
  let seenEvent = false;
  return runAssistantRound({
    clock: deps.clock,
    limiter: deps.limiter(),
    port: deps.port(),
    scope: opts.scope,
    signal: opts.signal,
    stallMessage: "子代理模型流式响应超时",
    request: {
      connection: opts.binding.connection,
      model: opts.binding.model,
      system: opts.system,
      messages,
      tools: opts.specs,
      maxOutput: opts.binding.maxTokens,
      ...(opts.thinking ? { thinking: opts.thinking } : {}),
      ...(opts.binding.temperature !== undefined ? { temperature: opts.binding.temperature } : {}),
      sessionId: opts.sessionId,
      cacheRetention: opts.binding.cacheRetention ?? "long",
    },
    onDelta(ev) {
      if (!seenEvent) {
        seenEvent = true;
        onFirstEvent?.();
      }
      if (ev.type === "text_delta") opts.onDelta?.(ev.delta);
    },
    onReset: opts.onReset,
  });
}

export async function runSubagentBranch(
  deps: BranchExecDeps,
  opts: BranchExecOptions,
): Promise<BranchRunResult> {
  const branchArtifacts: StagedArtifactNotice[] = [];
  const branchProposals: unknown[] = [];
  const baseHost = opts.toolCtx.host;
  const branchCtx: ToolCtx = {
    ...opts.toolCtx,
    signal: opts.signal,
    host: baseHost
      ? {
          ...baseHost,
          stageArtifact(artifact) {
            branchArtifacts.push(artifact);
            baseHost.stageArtifact(artifact);
          },
          spawnSubagent() {
            return Promise.reject(new AppError("gate.denied", "子代理不允许嵌套派生子代理"));
          },
        }
      : undefined,
  };

  const messages: AgentMessage[] = [
    { role: "user", id: deps.nextId("su"), text: opts.prompt, at: deps.clock.now() },
  ];
  let usage = emptyAgentUsage();
  let lastText = "";
  let firstActivityFired = false;
  let firstDone = false;
  const fireFirstActivity = () => {
    if (firstActivityFired) return;
    firstActivityFired = true;
    opts.onFirstActivity?.();
  };

  try {
    let finished = false;
    let loopBroken = false;
    let loopGuard = createLoopGuardState();
    for (let round = 0; round < opts.maxRounds; round++) {
      opts.signal.throwIfAborted();
      const answer = await invokeSubagentRound(
        deps,
        opts,
        messages,
        round === 0 ? fireFirstActivity : undefined,
      );
      if (!firstDone) {
        firstDone = true;
        fireFirstActivity();
      }
      const turnCost = resolveTurnCost(answer, opts.binding.price);
      usage = addAgentUsage(usage, { ...answer.usage, cost: turnCost });
      if (answer.text.trim()) lastText = answer.text.trim();
      messages.push({
        role: "assistant",
        id: deps.nextId("sa"),
        text: answer.text,
        toolCalls: answer.toolCalls,
        at: deps.clock.now(),
        origin: { connection: opts.binding.connection, model: opts.binding.model },
        ...(answer.raw !== undefined ? { raw: answer.raw } : {}),
      });
      if (answer.toolCalls.length === 0) {
        finished = true;
        break;
      }
      const roundErrors: boolean[] = [];
      await executeToolBatch(opts.tools, answer.toolCalls, branchCtx, {
        onBatchStart() {
          // no-op
        },
        onToolStart() {
          // no-op
        },
        onToolEnd(call, outcome) {
          roundErrors.push(outcome.isError);
          if (!outcome.isError) {
            const proposal = extractToolProposal(outcome.text);
            if (proposal !== undefined) branchProposals.push(proposal);
          }
          messages.push({
            role: "tool",
            id: deps.nextId("sr"),
            callId: call.id,
            name: call.name,
            text: capSubagentToolOutput(outcome.text),
            isError: outcome.isError,
            at: deps.clock.now(),
          });
        },
      });
      const nextGuard = advanceLoopGuard(loopGuard, answer.toolCalls, roundErrors);
      loopGuard = nextGuard;
      if (nextGuard.tripped) {
        loopBroken = true;
        break;
      }
    }
    if (!finished && !opts.signal.aborted) {
      messages.push({
        role: "user",
        id: deps.nextId("su"),
        text: loopBroken
          ? "检测到重复或震荡调用工具未取得进展，请立即停止调用工具，直接用中文输出当前结论与已暂存产物 id。"
          : "工具轮次已达上限，请直接用中文输出简明结论与已暂存产物 id，不要再调用工具。",
        at: deps.clock.now(),
      });
      const closing = await invokeSubagentRound(deps, opts, messages);
      const closingCost = resolveTurnCost(closing, opts.binding.price);
      usage = addAgentUsage(usage, { ...closing.usage, cost: closingCost });
      if (closing.text.trim()) {
        lastText = closing.text.trim();
      } else if (!lastText) {
        const artifactList = branchArtifacts.map((a) => `${a.kind}:${a.id}`).join("、");
        lastText = loopBroken
          ? `子代理因检测到重复工具调用已收敛停止${artifactList ? `；已暂存产物：${artifactList}` : ""}。`
          : `子代理已达工具轮次上限${artifactList ? `；已暂存产物：${artifactList}` : ""}。`;
      }
    }
    return {
      branchId: opts.branchId,
      label: opts.label,
      text: lastText,
      ok: true,
      usage,
      artifacts: branchArtifacts,
      proposals: branchProposals,
    };
  } catch (err) {
    fireFirstActivity();
    const appErr = classify(err);
    return {
      branchId: opts.branchId,
      label: opts.label,
      text: lastText,
      ok: false,
      usage,
      artifacts: branchArtifacts,
      proposals: branchProposals,
      error: appErr.message,
    };
  }
}
