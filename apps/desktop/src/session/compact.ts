/**
 * 会话上下文压缩（树状安全版）：
 *  - 优先走 fast 档位模型（未配置自动回落 primary），保留最近 keepRecentTokens 内的完整对话；
 *  - force=true 时（模型溢出恢复或手动整理）支持单轮多工具场景按安全 assistant 边界切分并放宽保底预算；
 *  - 按 fast 模型窗口对摘要输入限幅，并原样保留最新 session_checkpoint 防止长程目标丢失；
 *  - 将压缩自身消耗汇总进 conversation.usage。
 */
import { addAgentUsage } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import type { ModelGateway, ModelPrice } from "@zhizhang/core/model";
import type { SessionEvent } from "../shared/events.js";
import type { ContextSettings } from "../shared/settings.js";
import type { CompactResult } from "../shared/views.js";
import {
  activeMessages,
  replaceActiveBranchWithSummary,
  type ConversationStore,
} from "./history.js";
import { contextTokens, messageTokens } from "./projection.js";
import { COMPACT_SYSTEM } from "./prompt.js";
import { resolveTurnCost, runAssistantRound } from "./round.js";
import type { AgentMessage, AssistantPort, AssistantToolSpec, ConversationFile } from "./types.js";

export interface CompactBinding {
  connection: string;
  model: string;
  contextWindow?: number;
  maxTokens: number;
  price?: ModelPrice;
}

export interface CompactCtx {
  clock: Clock;
  store: ConversationStore;
  gateway(): ModelGateway;
  port(): AssistantPort;
  binding(): CompactBinding;
  context(): ContextSettings;
  nextId(prefix: string): string;
  emit(event: SessionEvent): void;
}

export interface CompactOptions {
  instructions?: string;
  signal?: AbortSignal;
  force?: boolean;
  tools?: readonly AssistantToolSpec[];
  model?: string;
}

function findSafeSplitIndex(
  messages: readonly AgentMessage[],
  keepBudget: number,
  force: boolean,
  model?: string,
): number {
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const effectiveBudget = force ? Math.max(512, Math.floor(keepBudget * 0.4)) : keepBudget;
  let keepFrom = messages.length;
  let kept = 0;
  let exceeded = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    kept += messageTokens(messages[i], model);
    if (kept > effectiveBudget) {
      exceeded = true;
      break;
    }
    if (messages[i].role === "user") keepFrom = i;
  }
  if (!exceeded && !force) return 0;

  if (lastUserIdx > 0) {
    if (keepFrom > lastUserIdx || keepFrom <= 0) keepFrom = lastUserIdx;
    return keepFrom;
  }
  // 单轮多工具场景（lastUserIdx <= 0）：仅在 force 或超出预算且有足够消息时按安全 assistant 边界切分
  if (!force && !exceeded) return 0;
  if (messages.length <= 2) return 0;
  for (let i = messages.length - 1; i >= 1; i--) {
    const prev = messages[i - 1];
    const curr = messages[i];
    // 不拆散 assistant(toolCalls) 与紧随其后的 tool 结果
    if (curr.role === "tool") continue;
    if (prev.role === "assistant" && prev.toolCalls.length > 0 && curr.role !== "assistant") {
      continue;
    }
    if (i <= messages.length - 1 && kept > effectiveBudget * 0.5) return i;
  }
  // 兜底：保留最后一组完整 assistant+tools 或最后 1 条非 tool 消息
  for (let i = messages.length - 1; i >= 1; i--) {
    if (messages[i].role === "assistant") return i;
  }
  return 0;
}

function formatMessageForTranscript(msg: AgentMessage): string {
  if (msg.role === "user") return `作者：${msg.text}`;
  if (msg.role === "summary") return `此前摘要：${msg.text}`;
  if (msg.role === "assistant") {
    const text = msg.text.trim();
    if (text) return `代理：${text}`;
    if (msg.toolCalls.length > 0) {
      return `代理调用工具：${msg.toolCalls.map((c) => c.name).join("、")}`;
    }
    return "代理：（无正文）";
  }
  if (msg.name === "session_checkpoint") {
    return `检查点 ${msg.name}：${msg.text.slice(0, 2000)}`;
  }
  return `工具 ${msg.name}：${msg.text.slice(0, 400)}`;
}

function clampTranscript(lines: string[], fastContextWindow: number): string {
  // 预留 30% 给系统提示与摘要输出，按保守 1.5 字符/token 上限截断，优先保留最新检查点与近期行
  const maxChars = Math.max(4000, Math.floor(fastContextWindow * 0.7 * 1.5));
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;
  const checkpointLine = [...lines]
    .reverse()
    .find((line) => line.startsWith("检查点 session_checkpoint"));
  const kept: string[] = [];
  let budget = maxChars - (checkpointLine ? checkpointLine.length + 40 : 0) - 80;
  for (let i = lines.length - 1; i >= 0 && budget > 0; i--) {
    const line = lines[i];
    if (line.length + 1 <= budget) {
      kept.push(line);
      budget -= line.length + 1;
    } else if (kept.length === 0) {
      kept.push(line.slice(0, budget));
      break;
    }
  }
  kept.reverse();
  const prefix = ["…（更早的对话片段已按摘要模型窗口截断）"];
  if (checkpointLine && !kept.includes(checkpointLine)) prefix.push(checkpointLine);
  return [...prefix, ...kept].join("\n");
}

export async function compactConversation(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  system: string,
  options: CompactOptions = {},
): Promise<CompactResult> {
  const binding = ctx.binding();
  const estimateModel = options.model ?? binding.model;
  const messages = activeMessages(conversation);
  const tokensBefore = contextTokens(system, messages, options.tools, estimateModel);
  const keepBudget = ctx.context().keepRecentTokens;
  const keepFrom = findSafeSplitIndex(messages, keepBudget, Boolean(options.force), estimateModel);
  const older = messages.slice(0, keepFrom);
  if (older.length === 0) {
    return { tokensBefore, tokensAfter: tokensBefore, summary: "" };
  }

  const lines = older.map(formatMessageForTranscript);
  const transcript = clampTranscript(lines, binding.contextWindow ?? 128_000);
  const controller = new AbortController();
  const activeSignal = options.signal ?? controller.signal;
  const answer = await runAssistantRound({
    clock: ctx.clock,
    gateway: ctx.gateway(),
    port: ctx.port(),
    tier: "fast",
    scope,
    signal: activeSignal,
    request: {
      connection: binding.connection,
      model: binding.model,
      system: COMPACT_SYSTEM,
      messages: [
        {
          role: "user",
          id: ctx.nextId("u"),
          at: ctx.clock.now(),
          text: [
            options.instructions?.trim() ? `压缩要求：${options.instructions.trim()}` : "",
            transcript,
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      tools: [],
      maxOutput: Math.min(2048, binding.maxTokens),
    },
  });

  const compactCost = resolveTurnCost(answer, binding.price);
  conversation.usage = addAgentUsage(conversation.usage, { ...answer.usage, cost: compactCost });

  const summary = answer.text.trim();
  replaceActiveBranchWithSummary(
    conversation,
    {
      role: "summary",
      id: ctx.nextId("s"),
      text: summary,
      at: ctx.clock.now(),
      replaced: older.length,
    },
    messages.slice(keepFrom),
    ctx.nextId,
  );
  conversation.updated = ctx.clock.iso();
  await ctx.store.save(conversation);
  const tokensAfter = contextTokens(
    system,
    activeMessages(conversation),
    options.tools,
    estimateModel,
  );
  ctx.emit({ type: "compacted", tokensBefore, tokensAfter });
  return { tokensBefore, tokensAfter, summary };
}
