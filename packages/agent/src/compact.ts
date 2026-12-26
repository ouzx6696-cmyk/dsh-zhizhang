/**
 * 会话上下文压缩（结构化纪元压缩 + 跨会话交接胶囊）：
 *  - 阶段 1（零模型确定性抽取）：精准提取 loadedSkills、沙箱产物 ID、待决提案 ID 与最新 session_checkpoint；
 *  - 阶段 2（fast 档位增量合并）：把先前 compactionState + 清洗对话合并为 StructuredCompactionState，
 *    彻底杜绝 400 字截断失忆与多次压缩递归漂移；
 *  - 严格守卫 Tool Pair 不拆散，配合 tree.ts CoW 重挂保留尾部原 ID，并维持 Tier 0+1 字节稳定。
 */
import { addAgentUsage, type ModeAgentSpec } from "@zhizhang/core/agent";
import { isAppError } from "@zhizhang/core/errors";
import type { Clock } from "@zhizhang/core/clock";
import type { ConcurrencyLimiter, ModelPrice } from "@zhizhang/core/model";
import { isRecord } from "@zhizhang/core/schema";
import { loadSkill, truncateAtBoundary, type SkillRoots } from "@zhizhang/core/skills";
import type { CompactResult, ContextSettings, SessionEvent } from "./contracts.js";
import { renderAdaptedSkillBody } from "./universal-tools.js";
import {
  extractDeterministicFacts,
  mergeCompactionState,
  renderCompactionMarkdown,
  renderHandoffCapsule,
  type StructuredCompactionState,
} from "./compaction-state.js";
import {
  handoffVisibleMessages,
  replaceActiveBranchWithSummary,
  resolveBranchCognitivePhase,
  resolveBranchCompactionState,
  setBranchCognitivePhase,
  setBranchCompactionState,
  visibleMessages,
  type ConversationStore,
} from "./history.js";
import { findPhasePolicy, isSkillBlockedInPhase } from "./phase.js";
import { contextTokens, messageTokens, toChatMessages } from "./projection.js";
import { fitSummaryInput } from "./compact-budget.js";
import { COMPACT_SYSTEM, stripInjectedSkillTags } from "./prompt.js";
import { requestOverhead, resolveTurnCost, runAssistantRound, totalUsageTokens } from "./round.js";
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
  store: Pick<ConversationStore, "save"> & {
    /** 仅记录摘要模型用量、未替换历史时的保存入口（不触发提案并发冲突）。 */
    saveUsage?(conversation: ConversationFile): Promise<void>;
  };
  decisions?(): ConversationFile["proposalDecisions"];
  limiter(): ConcurrencyLimiter;
  port(): AssistantPort;
  binding(path: string): CompactBinding;
  context(): ContextSettings;
  modeSpec?(mode: string): ModeAgentSpec;
  skillRoots?(mode: string): SkillRoots;
  nextId(prefix: string): string;
  emit(event: SessionEvent): void;
}

export interface CompactOptions {
  instructions?: string;
  signal?: AbortSignal;
  force?: boolean;
  tools?: readonly AssistantToolSpec[];
  model?: string;
  contextWindow?: number;
}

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
  if (msg.role === "user") return `作者：${stripInjectedSkillTags(msg.text)}`;
  if (msg.role === "summary")
    return `此前结构化摘要：${stripInjectedSkillTags(msg.text).slice(0, 2400)}`;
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
  if (msg.text.length > 1200) {
    return `工具 ${msg.name}（大载荷输出，已折叠，共 ${msg.text.length} 字）：${msg.text.slice(0, 360)}…`;
  }
  return `工具 ${msg.name}：${msg.text.slice(0, 800)}`;
}

async function synthesizeCompaction(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  messagesToSummarize: readonly AgentMessage[],
  options: { instructions?: string; signal?: AbortSignal },
): Promise<{ state: StructuredCompactionState; markdown: string; summaryTokens: number }> {
  options.signal?.throwIfAborted();
  const binding = ctx.binding(conversation.target.path);
  const prevState = resolveBranchCompactionState(conversation);
  const lines = messagesToSummarize.map(formatMessageForTranscript);
  const input = fitSummaryInput(binding, prevState, lines, options.instructions);
  const controller = new AbortController();
  const answer = await runAssistantRound({
    clock: ctx.clock,
    limiter: ctx.limiter(),
    port: ctx.port(),
    scope,
    signal: options.signal ?? controller.signal,
    contextWindow: binding.contextWindow,
    request: {
      connection: binding.connection,
      model: binding.model,
      system: COMPACT_SYSTEM,
      messages: [
        {
          role: "user",
          id: ctx.nextId("u"),
          at: ctx.clock.now(),
          text: input,
        },
      ],
      tools: [],
      thinking: "off",
      maxOutput: Math.min(2048, binding.maxTokens),
    },
  });
  options.signal?.throwIfAborted();
  const compactCost = resolveTurnCost(answer, binding.price);
  if (ctx.decisions) conversation.proposalDecisions = ctx.decisions();
  const facts = extractDeterministicFacts(
    messagesToSummarize,
    prevState,
    conversation.proposalDecisions,
  );
  conversation.usage = addAgentUsage(conversation.usage, { ...answer.usage, cost: compactCost });
  const merged = mergeCompactionState(answer.text, facts, prevState);
  const markdown = renderCompactionMarkdown(merged.state, merged.fallbackMarkdown);
  return { state: merged.state, markdown, summaryTokens: totalUsageTokens(answer.usage) };
}

const MAX_REINJECT_SKILLS = 3;
const MAX_REINJECT_CHARS = 12_000;

function collectKeptSkillIds(keptSuffix: readonly AgentMessage[]): Set<string> {
  const present = new Set<string>();
  for (const msg of keptSuffix) {
    if (msg.role === "user") {
      for (const m of msg.text.matchAll(/<injected_skill\b[^>]*\bid="([^"]+)"/g)) {
        if (m[1]) present.add(m[1]);
      }
    } else if (msg.role === "tool" && !msg.isError && msg.name === "skill_load") {
      try {
        const parsed: unknown = JSON.parse(msg.text);
        if (isRecord(parsed) && typeof parsed.skillId === "string" && parsed.skillId) {
          present.add(parsed.skillId);
        }
      } catch {
        // ignore non-JSON tool result
      }
    }
  }
  return present;
}

async function buildReinjectedSkillsBlock(
  ctx: CompactCtx,
  conversation: ConversationFile,
  keptSuffix: readonly AgentMessage[],
  orderedSkillIds: readonly string[],
  maxChars = MAX_REINJECT_CHARS,
): Promise<string | undefined> {
  if (!ctx.skillRoots || orderedSkillIds.length === 0 || maxChars < 160) return undefined;
  const present = collectKeptSkillIds(keptSuffix);
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (let i = orderedSkillIds.length - 1; i >= 0; i--) {
    const id = orderedSkillIds[i];
    if (!id || seen.has(id) || present.has(id)) continue;
    seen.add(id);
    candidates.push(id);
  }
  if (candidates.length === 0) return undefined;

  const spec = ctx.modeSpec?.(conversation.target.mode);
  const activePhase = resolveBranchCognitivePhase(conversation);
  const phasePolicy = findPhasePolicy(spec?.phases, activePhase);
  const roots = ctx.skillRoots(conversation.target.mode);
  const stylePack = await spec?.resolveStylePack?.(conversation.target).catch(() => undefined);

  const wrapperOverhead = "<reinjected_skills>\n\n</reinjected_skills>".length;
  let remaining = Math.min(MAX_REINJECT_CHARS, maxChars) - wrapperOverhead;
  const sections: string[] = [];
  for (const skillId of candidates) {
    if (remaining < 160 || sections.length >= MAX_REINJECT_SKILLS) break;
    if (isSkillBlockedInPhase(phasePolicy, skillId)) continue;
    const loaded = await loadSkill(conversation.target.mode, skillId, roots, {
      ...(stylePack ? { stylePack } : {}),
    }).catch(() => undefined);
    if (!loaded || isSkillBlockedInPhase(phasePolicy, loaded.id, loaded.command)) continue;
    const header = `### 已保活技能：${loaded.name} (${loaded.id})\n`;
    const adapted = renderAdaptedSkillBody(spec?.compatToolMap, loaded);
    const fullSection = `${header}${adapted}`;
    const sepCost = sections.length > 0 ? 2 : 0;
    if (fullSection.length + sepCost <= remaining) {
      sections.push(fullSection);
      remaining -= fullSection.length + sepCost;
    } else {
      const sliceBudget = remaining - sepCost - header.length;
      if (sliceBudget >= 80) {
        sections.push(`${header}${truncateAtBoundary(adapted, sliceBudget)}`);
      }
      break;
    }
  }
  if (sections.length === 0) return undefined;
  sections.reverse();
  return `<reinjected_skills>\n${sections.join("\n\n")}\n</reinjected_skills>`;
}

export async function compactConversation(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  system: string,
  options: CompactOptions = {},
): Promise<CompactResult> {
  options.signal?.throwIfAborted();
  const binding = ctx.binding(conversation.target.path);
  const estimateModel = options.model ?? binding.model;
  const messages = visibleMessages(conversation);
  const tokensBefore = contextTokens(system, messages, options.tools, estimateModel);
  const keepBudget = ctx.context().keepRecentTokens;
  const keepFrom = findSafeSplitIndex(messages, keepBudget, Boolean(options.force), estimateModel);
  const older = messages.slice(0, keepFrom);
  if (older.length === 0) {
    return { tokensBefore, tokensAfter: tokensBefore, summary: "", skipped: "no_history" };
  }

  const keptSuffix = messages.slice(keepFrom);
  const { state, markdown, summaryTokens } = await synthesizeCompaction(
    ctx,
    conversation,
    scope,
    older,
    options,
  );
  const orderedLoadedSkills = [
    ...new Set(conversation.loadedSkills ?? state.loadedSkills.map((s) => s.skillId)),
  ];
  const summaryAt = ctx.clock.now();
  const baseSummaryMsg: AgentMessage = {
    role: "summary",
    id: "s-budget-est",
    text: markdown,
    at: summaryAt,
    replaced: older.length,
  };
  const baseTokensAfter = contextTokens(
    system,
    [baseSummaryMsg, ...keptSuffix],
    options.tools,
    estimateModel,
  );
  const ceiling = Math.min(
    tokensBefore,
    options.contextWindow
      ? options.contextWindow - requestOverhead(keptSuffix.length + 1) - 128 + 1
      : tokensBefore,
  );
  if (baseTokensAfter >= ceiling) {
    options.signal?.throwIfAborted();
    await (ctx.store.saveUsage ?? ctx.store.save)(conversation);
    return {
      tokensBefore,
      tokensAfter: tokensBefore,
      summary: "",
      summaryTokens,
      skipped: baseTokensAfter >= tokensBefore ? "not_smaller" : "window_too_small",
    };
  }
  const headroomTokens = ceiling - baseTokensAfter;
  let reinjectedBlock: string | undefined;
  if (headroomTokens > 16) {
    let candidateBlock = await buildReinjectedSkillsBlock(
      ctx,
      conversation,
      keptSuffix,
      orderedLoadedSkills,
      MAX_REINJECT_CHARS,
    );
    if (candidateBlock) {
      let candidateTokens = contextTokens(
        system,
        [{ ...baseSummaryMsg, text: `${markdown}\n\n${candidateBlock}` }, ...keptSuffix],
        options.tools,
        estimateModel,
      );
      if (candidateTokens >= ceiling) {
        const blockTokens = Math.max(1, candidateTokens - baseTokensAfter);
        const fittedChars = Math.floor(
          ((headroomTokens - 4) * candidateBlock.length * 0.9) / blockTokens,
        );
        candidateBlock =
          fittedChars >= 160
            ? await buildReinjectedSkillsBlock(
                ctx,
                conversation,
                keptSuffix,
                orderedLoadedSkills,
                fittedChars,
              )
            : undefined;
        if (candidateBlock) {
          candidateTokens = contextTokens(
            system,
            [{ ...baseSummaryMsg, text: `${markdown}\n\n${candidateBlock}` }, ...keptSuffix],
            options.tools,
            estimateModel,
          );
        }
      }
      if (candidateBlock && candidateTokens < ceiling) {
        reinjectedBlock = candidateBlock;
      }
    }
  }
  const summaryText = reinjectedBlock ? `${markdown}\n\n${reinjectedBlock}` : markdown;

  options.signal?.throwIfAborted();
  const proposalKinds = ctx.modeSpec?.(conversation.target.mode).proposalKinds;
  const pendingCards = [
    ...new Map(
      toChatMessages(older, { proposalKinds })
        .flatMap((message) => message.proposals ?? [])
        .filter((card) => {
          const map = conversation.proposalDecisions;
          const decision = map && Object.hasOwn(map, card.id) ? map[card.id] : undefined;
          return !decision || decision === "applying";
        })
        .map((card) => [card.id, card]),
    ).values(),
  ];
  conversation.loadedSkills = orderedLoadedSkills;
  replaceActiveBranchWithSummary(
    conversation,
    {
      role: "summary",
      id: ctx.nextId("s"),
      text: summaryText,
      ...(pendingCards.length ? { pendingCards } : {}),
      at: summaryAt,
      replaced: older.length,
    },
    keptSuffix,
    ctx.nextId,
  );
  setBranchCompactionState(conversation, state);
  if (state.cognitivePhase && !resolveBranchCognitivePhase(conversation)) {
    setBranchCognitivePhase(conversation, state.cognitivePhase);
  }
  conversation.updated = ctx.clock.iso();
  await ctx.store.save(conversation);
  const tokensAfter = contextTokens(
    system,
    visibleMessages(conversation),
    options.tools,
    estimateModel,
  );
  ctx.emit({ type: "compacted", tokensBefore, tokensAfter });
  return { tokensBefore, tokensAfter, summary: markdown, summaryTokens };
}

/** 为「沉淀交接并开新会话」生成 <=400 字跨会话交接胶囊（不改写源会话压缩纪元，会记录本次摘要模型用量）。 */
export async function buildHandoffSummary(
  ctx: CompactCtx,
  conversation: ConversationFile,
  scope: string,
  options: { instructions?: string; signal?: AbortSignal } = {},
): Promise<string> {
  options.signal?.throwIfAborted();
  const messages = handoffVisibleMessages(conversation);
  const prevState = resolveBranchCompactionState(conversation);
  if (messages.length === 0) {
    return prevState
      ? renderHandoffCapsule(prevState)
      : `承接会话「${conversation.title || conversation.id}」`;
  }
  let capsule: string;
  try {
    const { state } = await synthesizeCompaction(ctx, conversation, scope, messages, options);
    capsule = renderHandoffCapsule(state);
  } catch (err) {
    options.signal?.throwIfAborted();
    if (
      !isAppError(err) ||
      !err.code.startsWith("model.") ||
      isAppError(err, "model.context_overflow")
    )
      throw err;
    const facts = extractDeterministicFacts(messages, prevState, conversation.proposalDecisions);
    const merged = mergeCompactionState("", facts, prevState);
    return renderHandoffCapsule(merged.state);
  }
  options.signal?.throwIfAborted();
  conversation.updated = ctx.clock.iso();
  await (ctx.store.saveUsage ?? ctx.store.save)(conversation);
  return capsule;
}
