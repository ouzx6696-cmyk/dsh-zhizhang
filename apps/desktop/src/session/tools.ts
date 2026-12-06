/**
 * Agent 工具执行适配：
 * - toolSpecs 按工具名严格字典序排序，保障 Tier 0 工具清单字节稳定以命中 KV-Cache；
 * - 遵守每个工具的 maxResultChars（Manus 双形态截断，默认 24000 字符）；
 * - 连续 readonly 工具并发批处理，其余工具严格串行执行。
 */
import { classify } from "@zhizhang/core/errors";
import { executeTool, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import type { AgentToolCall, AssistantToolSpec, AssistantTurnAnswer } from "./types.js";

export function toAssistantRecord(
  id: string,
  answer: AssistantTurnAnswer,
  at: number,
  origin: { connection: string; model: string },
  includeToolCalls = true,
) {
  const toolCalls = includeToolCalls ? answer.toolCalls : [];
  return {
    role: "assistant" as const,
    id,
    text: answer.text,
    ...(answer.thinking ? { thinking: answer.thinking } : {}),
    toolCalls,
    at,
    origin,
    ...(answer.raw !== undefined && (includeToolCalls || answer.toolCalls.length === 0)
      ? { raw: answer.raw }
      : {}),
  };
}

const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 24_000;

/** 生成确定性 UTF-16 码点字典序排序的 ToolSpec[]（KV-Cache Tier 0 核心不变量）。 */
export function toolSpecs(tools: readonly ToolDefinition[]): AssistantToolSpec[] {
  return [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.jsonSchema,
    }));
}

export interface ToolOutcome {
  text: string;
  isError: boolean;
}

function clipToolOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n…（工具返回已按预算截断，省略 ${omitted} 字符；如需完整细节请用更窄的筛选参数重试）`;
}

export async function runTool(
  tools: readonly ToolDefinition[],
  call: AgentToolCall,
  ctx: ToolCtx,
): Promise<ToolOutcome> {
  const def = tools.find((tool) => tool.name === call.name);
  if (!def) {
    return {
      text: JSON.stringify({
        ok: false,
        code: "input.not_found",
        message: `没有工具 ${call.name}`,
      }),
      isError: true,
    };
  }
  const maxChars = def.maxResultChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS;
  try {
    const result = await executeTool(def, call.args, ctx);
    if (!result.ok) {
      return { text: clipToolOutput(JSON.stringify(result), maxChars), isError: true };
    }
    const { ok: _ok, ...value } = result;
    const raw = def.render ? def.render(value) : JSON.stringify(value);
    return { text: clipToolOutput(raw, maxChars), isError: false };
  } catch (err) {
    const appErr = classify(err);
    if (appErr.code === "run.stopped" || ctx.signal?.aborted) {
      throw appErr;
    }
    return {
      text: JSON.stringify({ ok: false, code: appErr.code, message: appErr.message }),
      isError: true,
    };
  }
}

export interface ToolBatchCallbacks {
  onBatchStart(names: string[]): void;
  onToolStart(call: AgentToolCall): void;
  onToolEnd(call: AgentToolCall, outcome: ToolOutcome): void;
}

/** 计算单轮工具调用批的确定性指纹，用于检测连续重复打转。 */
function canonicalJson(val: unknown): string {
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(",")}]`;
  if (val && typeof val === "object") {
    const entries = Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(val);
}

export interface LoopGuardState {
  fingerprint: string;
  repeats: number;
  /** 最近 6 轮指纹滑窗：同时拦截周期-1 重复（A→A→A）与周期-2 震荡（A→B→A→B）。 */
  history?: string[];
}

export function createLoopGuardState(): LoopGuardState {
  return { fingerprint: "", repeats: 0, history: [] };
}

export function advanceLoopGuard(
  prev: LoopGuardState,
  calls: readonly AgentToolCall[],
  errorFlags: readonly boolean[],
  limit = 3,
): LoopGuardState & { tripped: boolean } {
  const fingerprint = calls
    .map((c, idx) => `${c.name}:${canonicalJson(c.args)}:${errorFlags[idx] ? 1 : 0}`)
    .join("|");
  const repeats = fingerprint && fingerprint === prev.fingerprint ? prev.repeats + 1 : 1;
  const history = [...(prev.history ?? []), fingerprint].slice(-6);
  const n = history.length;
  const twoCycleTripped =
    n >= 4 &&
    Boolean(history[n - 1]) &&
    Boolean(history[n - 2]) &&
    history[n - 1] !== history[n - 2] &&
    history[n - 1] === history[n - 3] &&
    history[n - 2] === history[n - 4];
  return { fingerprint, repeats, history, tripped: repeats >= limit || twoCycleTripped };
}

/** 连续无副作用只读工具并发批处理，其余工具严格串行执行。 */
export async function executeToolBatch(
  tools: readonly ToolDefinition[],
  toolCalls: readonly AgentToolCall[],
  ctx: ToolCtx,
  cb: ToolBatchCallbacks,
): Promise<void> {
  const toolMap = new Map(tools.map((tool) => [tool.name, tool]));
  const isReadonly = (name: string) => toolMap.get(name)?.readonly === true;
  let idx = 0;
  while (idx < toolCalls.length) {
    ctx.signal?.throwIfAborted();
    const first = toolCalls[idx];
    if (isReadonly(first.name)) {
      const batch = [first];
      while (
        idx + batch.length < toolCalls.length &&
        isReadonly(toolCalls[idx + batch.length].name)
      ) {
        batch.push(toolCalls[idx + batch.length]);
      }
      idx += batch.length;
      cb.onBatchStart(batch.map((c) => c.name));
      for (const call of batch) cb.onToolStart(call);
      const outcomes = await Promise.all(
        batch.map(async (call) => ({ call, outcome: await runTool(tools, call, ctx) })),
      );
      ctx.signal?.throwIfAborted();
      for (const { call, outcome } of outcomes) cb.onToolEnd(call, outcome);
    } else {
      idx += 1;
      cb.onBatchStart([first.name]);
      cb.onToolStart(first);
      const outcome = await runTool(tools, first, ctx);
      cb.onToolEnd(first, outcome);
    }
  }
}
