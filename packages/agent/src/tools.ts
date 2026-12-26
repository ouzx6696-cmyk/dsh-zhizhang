import { isRecord } from "@zhizhang/core/schema";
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
  hostText?: string;
  budget?: number;
}

/** 历史中的完整结果仅供宿主使用，模型只收到符合预算的完整 JSON 或原始短文本。 */
export function clipToolOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const summary: Record<string, unknown> = {
    truncated: true,
    originalChars: text.length,
    message: "工具返回已按预算截断，请缩小范围重试",
  };
  try {
    const value: unknown = JSON.parse(text);
    if (isRecord(value)) {
      for (const key of [
        "ok",
        "code",
        "complete",
        "mechanicalPassed",
        "hygienePassed",
        "count",
        "nextCursor",
        "candidateId",
        "chapterId",
        "revision",
        "contextId",
      ]) {
        const v = value[key];
        if (
          typeof v === "boolean" ||
          typeof v === "number" ||
          (typeof v === "string" && v.length <= 128)
        )
          summary[key] = v;
      }
      if (isRecord(value.proposal))
        summary.proposal = {
          id: value.proposal.id,
          kind: value.proposal.kind,
          requiresConfirmation: true,
        };
    }
  } catch {
    /* 自定义文本渲染器 */
  }
  const encode = (n: number) => JSON.stringify({ ...summary, preview: text.slice(0, n) });
  if (encode(0).length > maxChars) {
    for (const fallback of [JSON.stringify(summary), '{"truncated":true}', "{}", "0"])
      if (fallback.length <= maxChars) return fallback;
    return "0";
  }
  let low = 0,
    high = Math.min(text.length, maxChars);
  while (low < high) {
    const n = Math.ceil((low + high) / 2);
    if (encode(n).length <= maxChars) low = n;
    else high = n - 1;
  }
  return encode(low);
}

function outcome(raw: string, maxChars: number, isError: boolean, host = raw): ToolOutcome {
  const text = clipToolOutput(raw, maxChars);
  return { text, isError, budget: maxChars, ...(text !== host ? { hostText: host } : {}) };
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
      return outcome(JSON.stringify(result), maxChars, true);
    }
    const { ok: _ok, ...value } = result;
    const full = JSON.stringify(value);
    const raw = def.render ? def.render(value) : full;
    return outcome(raw, maxChars, false, full);
  } catch (err) {
    const appErr = classify(err);
    if (appErr.code === "run.stopped" || ctx.signal?.aborted) {
      throw appErr;
    }
    return outcome(
      JSON.stringify({ ok: false, code: appErr.code, message: appErr.message }),
      maxChars,
      true,
    );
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
  // Loading a manual may commit a phase transition. Respect call order within a batch.
  const isReadonly = (name: string) =>
    name !== "skill_load" && toolMap.get(name)?.readonly === true;
  let idx = 0;
  while (idx < toolCalls.length) {
    ctx.signal?.throwIfAborted();
    const first = toolCalls[idx];
    if (isReadonly(first.name)) {
      const batch = [first];
      while (
        batch.length < 8 &&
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
      ctx.signal?.throwIfAborted();
      cb.onToolEnd(first, outcome);
    }
  }
}
