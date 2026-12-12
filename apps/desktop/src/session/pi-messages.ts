/**
 * PI 消息与回答转换纯函数：
 *  - 把 PI AssistantMessage 映射成应用错误、用量、费用、正文、思考链与校验后的工具调用；
 *  - 把持久化对话消息转回 PI Context 所需的 Message 序列（自动修复孤立工具调用）。
 */
import {
  isContextOverflow,
  isRetryableAssistantError,
  validateToolArguments,
  type Api,
  type AssistantMessage,
  type Message,
  type Model,
  type Tool,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { AppError } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";
import {
  extractStatusCode,
  extractTextParts,
  extractThinkingParts,
  toJsonObject,
  ZERO_PI_USAGE,
} from "./pi-helpers.js";
import type { AgentMessage, AgentToolCall, AssistantTurnRequest, TurnUsage } from "@zhizhang/agent";
import { repairOrphanedToolCalls } from "@zhizhang/agent";

/** 把失败的回答映射成错误码；优先看结构化 HTTP 状态码与 PI 判定，不匹配中文文案。 */
export function answerError(message: AssistantMessage, contextWindow: number): AppError {
  const text = message.errorMessage ?? "";
  if (message.stopReason === "aborted") return new AppError("run.stopped", "模型请求已取消");
  if (isContextOverflow(message, contextWindow)) {
    return new AppError("model.context_overflow", text || "上下文超出模型窗口");
  }
  const status = extractStatusCode(message, text);
  if (status === 401 || status === 403) return new AppError("model.auth", text, { status });
  if (status === 402) return new AppError("model.balance", text, { status: 402 });
  if (status === 408) return new AppError("model.stalled", text || "模型请求超时", { status: 408 });
  if (status === 413)
    return new AppError("model.context_overflow", text || "请求体超出模型上下文限制", {
      status: 413,
    });
  if (status === 429) return new AppError("model.rate_limited", text, { status: 429 });
  if (status !== undefined && status >= 400 && status < 500)
    return new AppError("input.invalid", text || "请检查模型参数", { status });
  if (isRetryableAssistantError(message)) return new AppError("model.unavailable", text);
  return new AppError("model.unavailable", text || "模型请求失败");
}

export function usageOf(message: AssistantMessage): TurnUsage {
  return {
    input: message.usage.input,
    cachedInput: message.usage.cacheRead,
    output: message.usage.output,
    ...(message.usage.cacheWrite > 0 ? { cacheWrite: message.usage.cacheWrite } : {}),
  };
}

export function costOf(message: AssistantMessage, model: Model<Api>): number | null {
  const priced = model.cost.input > 0 || model.cost.output > 0;
  return priced ? message.usage.cost.total : null;
}

export const textOf = (message: AssistantMessage): string => extractTextParts(message.content);
export const thinkingOf = (message: AssistantMessage): string =>
  extractThinkingParts(message.content);

export function toolCallsOf(message: AssistantMessage, tools: readonly Tool[]): AgentToolCall[] {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  return message.content
    .filter((part): part is ToolCall => part.type === "toolCall")
    .map((part) => {
      const def = byName.get(part.name);
      if (def) {
        try {
          const coerced: unknown = validateToolArguments(def, part);
          if (isRecord(coerced)) return { id: part.id, name: part.name, args: coerced };
        } catch {
          // 留给 executeTool 返回结构化参数错误，不中断当前轮次
        }
      }
      return { id: part.id, name: part.name, args: { ...part.arguments } };
    });
}

function isPiAssistant(value: unknown): value is AssistantMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    value.role === "assistant" &&
    "content" in value &&
    Array.isArray(value.content)
  );
}

function rawToolCallsMatch(raw: AssistantMessage, calls: readonly AgentToolCall[]): boolean {
  const rawIds = raw.content
    .filter((part): part is ToolCall => part.type === "toolCall")
    .map((part) => part.id);
  if (rawIds.length !== calls.length) return false;
  return rawIds.every((id, idx) => id === calls[idx]?.id);
}

function pushUserMessage(out: Message[], content: string, timestamp: number): void {
  const prev = out[out.length - 1];
  if (prev && prev.role === "user" && typeof prev.content === "string") {
    prev.content = `${prev.content}\n\n${content}`;
    prev.timestamp = timestamp;
    return;
  }
  out.push({ role: "user", content, timestamp });
}

export function toPiMessages(
  messages: AgentMessage[],
  request: AssistantTurnRequest,
  model: Model<Api>,
): Message[] {
  const repaired = repairOrphanedToolCalls(messages);
  const out: Message[] = [];
  for (const msg of repaired) {
    if (msg.role === "user") {
      pushUserMessage(out, msg.text, msg.at);
    } else if (msg.role === "summary") {
      pushUserMessage(out, `【此前对话摘要】\n${msg.text}`, msg.at);
    } else if (msg.role === "tool") {
      out.push({
        role: "toolResult",
        toolCallId: msg.callId,
        toolName: msg.name,
        content: [{ type: "text", text: msg.text }],
        isError: msg.isError,
        timestamp: msg.at,
      });
    } else {
      const sameOrigin =
        msg.origin?.connection === request.connection && msg.origin.model === request.model;
      if (sameOrigin && isPiAssistant(msg.raw) && rawToolCallsMatch(msg.raw, msg.toolCalls)) {
        out.push(msg.raw);
        continue;
      }
      const content = [
        ...(msg.text ? [{ type: "text" as const, text: msg.text }] : []),
        ...msg.toolCalls.map((call): ToolCall => ({
          type: "toolCall",
          id: call.id,
          name: call.name,
          arguments: toJsonObject(call.args),
        })),
      ];
      out.push({
        role: "assistant",
        content: content.length > 0 ? content : [{ type: "text" as const, text: "（继续）" }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: ZERO_PI_USAGE,
        stopReason: msg.toolCalls.length > 0 ? "toolUse" : "stop",
        timestamp: msg.at,
      });
    }
  }
  return out;
}
