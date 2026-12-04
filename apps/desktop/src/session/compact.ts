/**
 * 会话上下文压缩（结构化纪元压缩 + 跨会话交接胶囊）：
 *  - 阶段 1（零模型确定性抽取）：精准提取 loadedSkills、沙箱产物 ID、待决提案 ID 与最新 session_checkpoint；
 *  - 阶段 2（fast 档位增量合并）：把先前 compactionState + 清洗对话合并为 StructuredCompactionState，
 *    彻底杜绝 400 字截断失忆与多次压缩递归漂移；
 *  - 严格守卫 Tool Pair 不拆散，配合 tree.ts CoW 重挂保留尾部原 ID，并维持 Tier 0+1 字节稳定。
 */
import { addAgentUsage } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import type { ModelGateway, ModelPrice } from "@zhizhang/core/model";
import type { SessionEvent } from "../shared/events.js";
import type { ContextSettings } from "../shared/settings.js";
import type { CompactResult } from "../shared/views.js";
import {
  extractDeterministicFacts,
  mergeCompactionState,
  renderCompactionMarkdown,
  renderHandoffCapsule,
  type StructuredCompactionState,
} from "./compaction-state.js";
import {
  activeMessages,
  replaceActiveBranchWithSummary,
  resolveBranchCompactionState,
  setBranchCompactionState,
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

const BULKY_READ_TOOLS = new Set([
  "context_build",
  "chapter_read",
  "work_read",
  "work_search",
  "bible_query",
  "tt_read",
]);

function isSafeSplitBoundary(messages: readonly AgentMessage[], index: number): boolean {
  if (index <= 0 || index >= messages.length) return false;
  const curr = messages[index];
  const prev = messages[index - 1];
  if (curr.role === "tool") return false;
  if (prev.role === "assistant" && prev.toolCalls.length > 0) return false;
  return true;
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
    if (messages[i].role === "user" && isSafeSplitBoundary(messages, i)) keepFrom = i;
  }
  if (!exceeded && !force) return 0;

  if (lastUserIdx > 0) {
    if (keepFrom > lastUserIdx || keepFrom <= 0) keepFrom = lastUserIdx;
    while (keepFrom > 0 && !isSafeSplitBoundary(messages, keepFrom)) keepFrom -= 1;
    const onlySummaryPrefix =
      keepFrom > 0 && messages.slice(0, keepFrom).every((m) => m.role === "summary");
    if (!onlySummaryPrefix) return keepFrom;
    // 交接/压缩后首轮单回合溢出：仅摘要前缀无法瘦身，回落至 lastUserIdx 之后的轮内安全边界
    for (let i = messages.length - 1; i > lastUserIdx; i--) {
      if (messages[i].role === "assistant" && isSafeSplitBoundary(messages, i)) return i;
    }
    return keepFrom;
  }
  if (messages.length <= 2) return 0;
  for (let i = messages.length - 1; i >= 1; i--) {
    if (isSafeSplitBoundary(messages, i) && kept > effectiveBudget * 0.5) return i;
  }
  for (let i = messages.length - 1; i >= 1; i--) {
    if (messages[i].role === "assistant" && isSafeSplitBoundary(messages, i)) return i;
  }
  return 0;
}

function formatMessageForTranscript(msg: AgentMessage): string {
  if (msg.role === "user") return `作者：${msg.text}`;
  if (msg.role === "summary") return `此前结构化摘要：${msg.text.slice(0, 2400)}`;
  if (msg.role === "assistant") {
    const text = msg.text.trim();
    if (text) return `代理：${text}`;
    if (msg.toolCalls.length > 0) {
      return `代理调用工具：${msg.toolCalls.map((c) => c.name).join("、")}`;
    }
    return "代理：（无正文）";
  }
  if (msg.name === "session_checkpoint") return `检查点：${msg.text.slice(0, 2000)}`;
  if (msg.name === "skill_load") return `已加载技能(${msg.name})：${msg.text.slice(0, 320)}`;
  if (BULKY_READ_TOOLS.has(msg.name) && msg.text.length > 1200) {
    return `工具 ${msg.name}（只读大载荷，已折叠，共 ${msg.text.length} 字）：${msg.text.slice(0, 360)}…`;
  }
  return `工具 ${msg.name}：${msg.text.slice(0, 800)}`;
}

function clampTranscript(lines: string[], fastContextWindow: number): string {
  const maxChars = Math.max(4000, Math.floor(fastContextWindow * 0.7 * 1.5));
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;
  const checkpointLine = [...lines].reverse().find((line) => line.startsWith("检查点："));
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

function buildSynthesizerInput(
  prev: StructuredCompactionState | undefined,
  transcript: string,
  instructions?: string,
): string {
  const parts: string[] = [];
  if (instructions?.trim()) parts.push(`压缩要求：${instructions.trim()}`);
  if (prev) {
    parts.push(
      `上一纪元已锁定状态（请在此基础上增量合并，绝不丢弃仍生效的 lockedDecisions）：\n${JSON.stringify(
        {
          activeTask: prev.activeTask,
          scopeSummary: prev.scopeSummary,
          lockedDecisions: prev.lockedDecisions,
          continuityFacts: prev.continuityFacts,
          openNextSteps: prev.openNextSteps,
        },
      )}`,
    );
  }
  parts.push(transcript);
  return parts.join("\n\n");
}

async function synthesizeCompaction(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  messagesToSummarize: readonly AgentMessage[],
  options: { instructions?: string; signal?: AbortSignal },
): Promise<{ state: StructuredCompactionState; markdown: string }> {
  const binding = ctx.binding();
  const prevState = resolveBranchCompactionState(conversation);
  const facts = extractDeterministicFacts(messagesToSummarize, prevState);
  const lines = messagesToSummarize.map(formatMessageForTranscript);
  const transcript = clampTranscript(lines, binding.contextWindow ?? 128_000);
  const controller = new AbortController();
  const answer = await runAssistantRound({
    clock: ctx.clock,
    gateway: ctx.gateway(),
    port: ctx.port(),
    tier: "fast",
    scope,
    signal: options.signal ?? controller.signal,
    request: {
      connection: binding.connection,
      model: binding.model,
      system: COMPACT_SYSTEM,
      messages: [
        {
          role: "user",
          id: ctx.nextId("u"),
          at: ctx.clock.now(),
          text: buildSynthesizerInput(prevState, transcript, options.instructions),
        },
      ],
      tools: [],
      maxOutput: Math.min(2048, binding.maxTokens),
    },
  });
  const compactCost = resolveTurnCost(answer, binding.price);
  conversation.usage = addAgentUsage(conversation.usage, { ...answer.usage, cost: compactCost });
  const merged = mergeCompactionState(answer.text, facts, prevState);
  const markdown = renderCompactionMarkdown(merged.state, merged.fallbackMarkdown);
  return { state: merged.state, markdown };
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

  const { state, markdown } = await synthesizeCompaction(ctx, conversation, scope, older, options);
  conversation.loadedSkills = [
    ...new Set([...(conversation.loadedSkills ?? []), ...state.loadedSkills.map((s) => s.skillId)]),
  ];

  replaceActiveBranchWithSummary(
    conversation,
    {
      role: "summary",
      id: ctx.nextId("s"),
      text: markdown,
      at: ctx.clock.now(),
      replaced: older.length,
    },
    messages.slice(keepFrom),
    ctx.nextId,
  );
  setBranchCompactionState(conversation, state);
  conversation.updated = ctx.clock.iso();
  await ctx.store.save(conversation);
  const tokensAfter = contextTokens(
    system,
    activeMessages(conversation),
    options.tools,
    estimateModel,
  );
  ctx.emit({ type: "compacted", tokensBefore, tokensAfter });
  return { tokensBefore, tokensAfter, summary: markdown };
}

/** 为「沉淀交接并开新会话」生成 <=400 字跨会话交接胶囊（纯只读提炼，不改写源会话压缩纪元）。 */
export async function buildHandoffSummary(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  options: { instructions?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const messages = activeMessages(conversation);
  const prevState = resolveBranchCompactionState(conversation);
  if (messages.length === 0) {
    return prevState
      ? renderHandoffCapsule(prevState)
      : `承接会话「${conversation.title || conversation.id}」`;
  }
  try {
    const { state } = await synthesizeCompaction(ctx, conversation, scope, messages, options);
    conversation.updated = ctx.clock.iso();
    await ctx.store.save(conversation);
    return renderHandoffCapsule(state);
  } catch {
    const facts = extractDeterministicFacts(messages, prevState);
    const merged = mergeCompactionState("", facts, prevState);
    return renderHandoffCapsule(merged.state);
  }
}
