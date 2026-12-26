/** PI Tree Session 磁盘记录反序列化辅助（供 history.ts 使用）。 */
import { emptyAgentUsage, type AgentUsage } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { isRecord } from "@zhizhang/core/schema";
import type { ConversationHandoff, ConversationKind, ConversationScopeRef } from "./contracts.js";
import { parseCompactionState } from "./compaction-state.js";
import { normalizeRevisionRounds } from "./phase.js";
import type {
  AgentMessage,
  AgentToolCall,
  ConversationBranchMeta,
  ConversationFile,
  JsonArgs,
} from "./types.js";

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseToolCall(value: unknown): AgentToolCall | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string")
    return undefined;
  const args: JsonArgs = isRecord(value.args) ? value.args : {};
  return { id: value.id, name: value.name, args };
}

function parseMessage(value: unknown): AgentMessage | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim()) return undefined;
  const parentId =
    typeof value.parentId === "string" && value.parentId ? value.parentId : undefined;
  const phase = typeof value.phase === "string" && value.phase ? value.phase : undefined;
  const base = {
    id: value.id,
    at: num(value.at),
    ...(parentId ? { parentId } : {}),
    ...(phase ? { phase } : {}),
    ...(value.private === true ? { private: true } : {}),
  };
  switch (value.role) {
    case "user":
      return { role: "user", ...base, text: text(value.text) };
    case "summary":
      return {
        role: "summary",
        ...(Array.isArray(value.pendingCards) ? { pendingCards: value.pendingCards } : {}),
        ...base,
        text: text(value.text),
        replaced: num(value.replaced),
      };
    case "tool":
      return {
        role: "tool",
        ...base,
        ...(typeof value.hostText === "string" ? { hostText: value.hostText } : {}),
        callId: text(value.callId),
        name: text(value.name),
        text: text(value.text),
        isError: value.isError === true,
      };
    case "assistant": {
      const calls = Array.isArray(value.toolCalls) ? value.toolCalls.map(parseToolCall) : [];
      const origin = isRecord(value.origin)
        ? { connection: text(value.origin.connection), model: text(value.origin.model) }
        : undefined;
      const thinking =
        typeof value.thinking === "string" && value.thinking ? value.thinking : undefined;
      return {
        role: "assistant",
        ...base,
        text: text(value.text),
        ...(thinking ? { thinking } : {}),
        toolCalls: calls.filter((c): c is AgentToolCall => c !== undefined),
        ...(origin ? { origin } : {}),
        ...(value.raw !== undefined ? { raw: value.raw } : {}),
      };
    }
    default:
      return undefined;
  }
}

function parseUsage(value: unknown): AgentUsage {
  if (!isRecord(value)) return emptyAgentUsage();
  return {
    input: num(value.input),
    cachedInput: num(value.cachedInput),
    cacheWrite: num(value.cacheWrite),
    output: num(value.output),
    cost: typeof value.cost === "number" ? value.cost : value.cost === null ? null : 0,
  };
}

function parseBranches(value: unknown): ConversationBranchMeta[] {
  if (!Array.isArray(value)) return [];
  const out: ConversationBranchMeta[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.leafId !== "string") continue;
    const compactionState = parseCompactionState(item.compactionState);
    const cognitivePhase = text(item.cognitivePhase).trim() || undefined;
    const revisionRounds = normalizeRevisionRounds(item.revisionRounds);
    out.push({
      id: item.id,
      label: text(item.label) || "主线",
      leafId: item.leafId,
      at: num(item.at),
      ...(typeof item.lastDeltaSnapshot === "string" && item.lastDeltaSnapshot
        ? { lastDeltaSnapshot: item.lastDeltaSnapshot }
        : {}),
      ...(compactionState ? { compactionState } : {}),
      ...(cognitivePhase ? { cognitivePhase } : {}),
      ...(revisionRounds ? { revisionRounds } : {}),
    });
  }
  return out;
}

export function parseKind(value: unknown): ConversationKind | undefined {
  switch (value) {
    case "general":
    case "plan":
    case "write":
    case "review":
    case "ledger":
    case "health":
    case "dissect":
      return value;
    default:
      return undefined;
  }
}

export function parseScopeRef(value: unknown): ConversationScopeRef | undefined {
  if (typeof value === "string" && value.startsWith("{")) {
    try {
      return parseScopeRef(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value)) return undefined;
  const out: ConversationScopeRef = {};
  if (typeof value.volume === "number" && Number.isFinite(value.volume)) out.volume = value.volume;
  if (typeof value.actId === "string" && value.actId) out.actId = value.actId;
  if (typeof value.chapterId === "string" && value.chapterId) out.chapterId = value.chapterId;
  if (typeof value.articleId === "string" && value.articleId) out.articleId = value.articleId;
  return Object.keys(out).length ? out : undefined;
}

function parseHandoff(value: unknown): ConversationHandoff | undefined {
  if (!isRecord(value)) return undefined;
  const fromConversationId = text(value.fromConversationId);
  const summary = text(value.summary);
  if (!fromConversationId || !summary) return undefined;
  return { fromConversationId, summary, at: text(value.at) };
}

function findDeepestLeafId(nodes: Record<string, AgentMessage>): string {
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    const cached = depthMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    const node = nodes[id];
    if (!node) return 0;
    visiting.add(id);
    const parentDepth = node.parentId && nodes[node.parentId] ? depthOf(node.parentId) : 0;
    visiting.delete(id);
    const depth = parentDepth + 1;
    depthMemo.set(id, depth);
    return depth;
  };
  let bestId = "";
  let bestDepth = -1;
  let bestAt = -1;
  for (const [id, node] of Object.entries(nodes)) {
    const depth = depthOf(id);
    if (depth > bestDepth || (depth === bestDepth && node.at > bestAt)) {
      bestId = id;
      bestDepth = depth;
      bestAt = node.at;
    }
  }
  return bestId;
}

function parseProposalDecisions(
  value: unknown,
): Record<string, "applying" | "applied" | "dismissed"> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, "applying" | "applied" | "dismissed"> = {};
  let count = 0;
  for (const [k, v] of Object.entries(value)) {
    if (!k) continue;
    if (v === "applying" || v === "applied" || v === "dismissed") {
      out[k] = v;
      count += 1;
      if (count >= 2000) break;
    }
  }
  return count > 0 ? out : undefined;
}

export interface ConversationParseOptions {
  isSupportedMode?(mode: string): boolean;
}

export function parseConversation(
  raw: string,
  file: string,
  opts?: ConversationParseOptions,
): ConversationFile {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AppError("storage.format_unsupported", `对话记录无法解析：${file}`, { file });
  }
  if (
    !isRecord(data) ||
    data.format !== FORMAT_VERSION ||
    typeof data.id !== "string" ||
    !isRecord(data.target) ||
    !isRecord(data.nodes)
  ) {
    throw new AppError("storage.format_unsupported", `不支持的对话记录格式：${file}`, { file });
  }
  const rawMode = typeof data.target.mode === "string" ? data.target.mode.trim() : "";
  if (!rawMode || (opts?.isSupportedMode && !opts.isSupportedMode(rawMode))) {
    throw new AppError("storage.format_unsupported", `不支持的写作模式：${rawMode || "(空)"}`, {
      file,
      mode: rawMode,
    });
  }
  const mode = rawMode;
  const nodes: Record<string, AgentMessage> = {};
  const warnings: string[] = [];
  let droppedNodes = 0;
  for (const [id, rawNode] of Object.entries(data.nodes)) {
    const parsed = parseMessage(rawNode);
    if (parsed && parsed.id === id) nodes[id] = parsed;
    else droppedNodes += 1;
  }
  if (droppedNodes > 0) {
    warnings.push(`检测到 ${droppedNodes} 条损坏消息节点已跳过`);
  }
  let brokenLinks = 0;
  for (const node of Object.values(nodes)) {
    if (node.parentId && !nodes[node.parentId]) brokenLinks += 1;
  }
  if (brokenLinks > 0) {
    warnings.push(`检测到 ${brokenLinks} 处父节点断链，历史上下文可能不完整`);
  }
  let activeLeafId = text(data.activeLeafId);
  if (activeLeafId && !nodes[activeLeafId]) {
    const fallbackLeaf = findDeepestLeafId(nodes);
    warnings.push(
      fallbackLeaf
        ? `活跃叶节点 ${activeLeafId} 缺失，已自动回退到最长分支叶节点 ${fallbackLeaf}`
        : `活跃叶节点 ${activeLeafId} 缺失且无可用回退节点`,
    );
    activeLeafId = fallbackLeaf;
  } else if (!activeLeafId && Object.keys(nodes).length > 0) {
    activeLeafId = findDeepestLeafId(nodes);
  }
  const activeBranchId = text(data.activeBranchId) || undefined;
  const frozenSkillIndex = text(data.frozenSkillIndex) || undefined;
  const kind = parseKind(data.kind);
  const scopeRef = parseScopeRef(data.scopeRef);
  const loadedSkills = Array.isArray(data.loadedSkills)
    ? data.loadedSkills.filter((s): s is string => typeof s === "string" && s.length > 0)
    : undefined;
  const compactionState = parseCompactionState(data.compactionState);
  const cognitivePhase = text(data.cognitivePhase).trim() || undefined;
  const privateHistoryPhase = text(data.privateHistoryPhase).trim() || undefined;
  const revisionRounds = normalizeRevisionRounds(data.revisionRounds);
  const handoffFrom = parseHandoff(data.handoffFrom);
  const proposalDecisions = parseProposalDecisions(data.proposalDecisions);
  return {
    format: FORMAT_VERSION,
    id: data.id,
    target: { mode, path: text(data.target.path) },
    title: text(data.title),
    ...(kind ? { kind } : {}),
    ...(scopeRef ? { scopeRef } : {}),
    ...(data.archived === true ? { archived: true } : {}),
    ...(loadedSkills?.length ? { loadedSkills } : {}),
    ...(proposalDecisions ? { proposalDecisions } : {}),
    ...(compactionState ? { compactionState } : {}),
    ...(cognitivePhase ? { cognitivePhase } : {}),
    ...(privateHistoryPhase ? { privateHistoryPhase } : {}),
    ...(revisionRounds ? { revisionRounds } : {}),
    ...(handoffFrom ? { handoffFrom } : {}),
    ...(warnings.length ? { parseWarnings: warnings } : {}),
    created: text(data.created),
    updated: text(data.updated),
    ...(frozenSkillIndex ? { frozenSkillIndex } : {}),
    frozenAnchor: text(data.frozenAnchor),
    lastDeltaSnapshot: text(data.lastDeltaSnapshot),
    activeLeafId,
    ...(activeBranchId ? { activeBranchId } : {}),
    nodes,
    branches: parseBranches(data.branches),
    usage: parseUsage(data.usage),
  };
}
