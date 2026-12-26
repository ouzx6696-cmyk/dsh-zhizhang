/**
 * PI Tree Session 纯树结构操作：
 *  - activeMessages：从 activeLeafId 沿 parentId 链回溯得到当前活跃分支（根 → 叶）；
 *  - appendMessage：按 activeBranchId 在活跃叶节点追加消息，杜绝最新消息分叉误推进主干；
 *  - forkAtMessage：在任意历史消息节点创建无损分叉并切换到新分支（分叉点前 KV-Cache 100% 复用）；
 *  - selectBranch / selectLeaf / listBranches / replaceActiveBranchWithSummary（含孤儿节点回收）。
 */
import type { CognitivePhaseId } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import type { ConversationBranchItem } from "./contracts.js";
import type { StructuredCompactionState } from "./compaction-state.js";
import type { AgentMessage, ConversationBranchMeta, ConversationFile } from "./types.js";

/** 解析当前活跃分支对象（优先按 activeBranchId 匹配，未指定时按 activeLeafId 或首分支回落）。 */
export function resolveActiveBranch(conv: ConversationFile): ConversationBranchMeta | undefined {
  if (conv.activeBranchId) {
    const byId = conv.branches.find((b) => b.id === conv.activeBranchId);
    if (byId) return byId;
  }
  if (conv.activeLeafId) {
    return conv.branches.find((b) => b.leafId === conv.activeLeafId);
  }
  return conv.branches[0];
}

function cloneCompactionState(
  state: StructuredCompactionState | undefined,
): StructuredCompactionState | undefined {
  if (!state) return undefined;
  return {
    ...state,
    loadedSkills: state.loadedSkills.map((s) => ({ ...s, references: [...s.references] })),
    lockedDecisions: [...state.lockedDecisions],
    stagedArtifacts: state.stagedArtifacts.map((a) => ({ ...a })),
    pendingProposals: state.pendingProposals.map((p) => ({ ...p })),
    continuityFacts: [...state.continuityFacts],
    openNextSteps: [...state.openNextSteps],
    ...(state.checkpoint
      ? {
          checkpoint: {
            goal: state.checkpoint.goal,
            completed: [...state.checkpoint.completed],
            nextSteps: [...state.checkpoint.nextSteps],
            ...(state.checkpoint.blockers ? { blockers: [...state.checkpoint.blockers] } : {}),
          },
        }
      : {}),
  };
}

/** 读取当前活跃分支的压缩账单（单分支/未建分支会话回落顶层镜像）。 */
export function resolveBranchCompactionState(
  conv: ConversationFile,
): StructuredCompactionState | undefined {
  const active = resolveActiveBranch(conv);
  return active?.compactionState ?? (conv.branches.length <= 1 ? conv.compactionState : undefined);
}

/** 将压缩账单写入当前活跃分支；多分支会话清除顶层镜像以防跨分支污染。 */
export function setBranchCompactionState(
  conv: ConversationFile,
  state: StructuredCompactionState,
): void {
  const active = resolveActiveBranch(conv);
  if (active) active.compactionState = state;
  conv.compactionState = conv.branches.length <= 1 ? state : undefined;
}

/** 读取当前活跃分支的认知阶段（单分支/未建分支会话回落顶层镜像）。 */
export function resolveBranchCognitivePhase(conv: ConversationFile): CognitivePhaseId | undefined {
  const active = resolveActiveBranch(conv);
  return active?.cognitivePhase ?? (conv.branches.length <= 1 ? conv.cognitivePhase : undefined);
}

/** 将认知阶段写入当前活跃分支，单分支同步顶层镜像，多分支隔离。 */
export function setBranchCognitivePhase(
  conv: ConversationFile,
  phase: CognitivePhaseId | undefined,
): void {
  const active = resolveActiveBranch(conv);
  if (active) active.cognitivePhase = phase;
  conv.cognitivePhase = conv.branches.length <= 1 ? phase : undefined;
}

/** 读取当前活跃分支的审改轮次计数映射。 */
export function resolveBranchRevisionRounds(
  conv: ConversationFile,
): Record<string, number> | undefined {
  const active = resolveActiveBranch(conv);
  return active?.revisionRounds ?? (conv.branches.length <= 1 ? conv.revisionRounds : undefined);
}

/** 将审改轮次计数映射写入当前活跃分支，多分支互不污染。 */
export function setBranchRevisionRounds(
  conv: ConversationFile,
  rounds: Record<string, number> | undefined,
): void {
  const active = resolveActiveBranch(conv);
  if (active) active.revisionRounds = rounds;
  conv.revisionRounds = conv.branches.length <= 1 ? rounds : undefined;
}

/** 从 activeLeafId 沿 parentId 链回溯得到当前分支的线性消息序列（根 → 叶）。 */
export function activeMessages(conv: ConversationFile): AgentMessage[] {
  const pathNodes: AgentMessage[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = conv.activeLeafId || undefined;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = conv.nodes[cursor];
    if (!node) break;
    pathNodes.push(node);
    cursor = node.parentId;
  }
  pathNodes.reverse();
  return pathNodes;
}

/**
 * 模型提示词与压缩只使用“当前可见”的历史：私有阶段产生的代理/工具/摘要消息
 * 仅在当前仍处于同一私有阶段时保留；作者消息始终保留。UI 仍用 activeMessages。
 */
function messagesForPhase(
  conv: ConversationFile,
  currentPhase: CognitivePhaseId | undefined,
): AgentMessage[] {
  const all = activeMessages(conv);
  const toolResultsByCall = new Map<string, AgentMessage[]>();
  for (const msg of all) {
    if (msg.role !== "tool") continue;
    const list = toolResultsByCall.get(msg.callId) ?? [];
    list.push(msg);
    toolResultsByCall.set(msg.callId, list);
  }
  const hiddenAssistant = new Set<string>();
  const hiddenCalls = new Set<string>();
  for (const msg of all) {
    if (msg.role !== "assistant") continue;
    const toolCalls = Array.isArray(msg.toolCalls) ? msg.toolCalls : [];
    for (const call of toolCalls) {
      const privateResult = (toolResultsByCall.get(call.id) ?? []).some(
        (result) => result.role === "tool" && result.private && result.phase !== currentPhase,
      );
      if ((msg.private && msg.phase !== currentPhase) || privateResult) {
        hiddenAssistant.add(msg.id);
        for (const owned of toolCalls) hiddenCalls.add(owned.id);
        break;
      }
    }
    if (msg.private && msg.phase !== currentPhase && toolCalls.length === 0)
      hiddenAssistant.add(msg.id);
  }
  return all.filter((msg) => {
    if (msg.role === "assistant" && hiddenAssistant.has(msg.id)) return false;
    if (msg.role === "tool" && hiddenCalls.has(msg.callId)) return false;
    if (msg.role === "tool" && msg.private && msg.phase !== currentPhase) return false;
    return !msg.private || (currentPhase !== undefined && msg.phase === currentPhase);
  });
}

export function visibleMessages(conv: ConversationFile): AgentMessage[] {
  return messagesForPhase(conv, resolveBranchCognitivePhase(conv));
}

/** 跨会话交接总是离开当前阶段，因此不携带任何私有阶段消息（作者消息仍保留）。 */
export function handoffVisibleMessages(conv: ConversationFile): AgentMessage[] {
  return messagesForPhase(conv, undefined);
}

/** 向当前活跃叶节点追加一条消息，并同步更新活跃分支指针。 */
export function appendMessage(conv: ConversationFile, msg: AgentMessage): AgentMessage {
  const prevLeaf = conv.activeLeafId || undefined;
  const privatePhase = conv.privateHistoryPhase;
  const linked: AgentMessage = {
    ...msg,
    ...(privatePhase ? { phase: privatePhase } : {}),
    ...(privatePhase && msg.role !== "user" ? { private: true } : {}),
    ...(prevLeaf ? { parentId: prevLeaf } : {}),
  };
  conv.nodes[linked.id] = linked;
  conv.activeLeafId = linked.id;

  const activeBranch =
    (conv.activeBranchId ? conv.branches.find((b) => b.id === conv.activeBranchId) : undefined) ??
    (prevLeaf ? conv.branches.find((b) => b.leafId === prevLeaf) : undefined);

  if (activeBranch) {
    activeBranch.leafId = linked.id;
    activeBranch.at = linked.at;
    conv.activeBranchId = activeBranch.id;
  } else if (conv.branches.length === 0) {
    conv.branches.push({
      id: "main",
      label: "主线",
      leafId: linked.id,
      at: linked.at,
      ...(conv.lastDeltaSnapshot ? { lastDeltaSnapshot: conv.lastDeltaSnapshot } : {}),
      ...(conv.cognitivePhase ? { cognitivePhase: conv.cognitivePhase } : {}),
      ...(conv.revisionRounds ? { revisionRounds: { ...conv.revisionRounds } } : {}),
    });
    conv.activeBranchId = "main";
  } else {
    const branchNum = conv.branches.length + 1;
    const id = `b-${branchNum}-${linked.at.toString(36)}`;
    conv.branches.push({
      id,
      label: `分支 ${branchNum}`,
      leafId: linked.id,
      at: linked.at,
    });
    conv.activeBranchId = id;
  }
  return linked;
}

/** 在指定消息节点上创建分叉：保留原分支叶节点不变，把 activeLeafId 与 activeBranchId 切到新分支。 */
export function forkAtMessage(
  conv: ConversationFile,
  fromMessageId: string,
  label: string | undefined,
  now: number,
): void {
  if (!conv.nodes[fromMessageId]) {
    throw new AppError("input.not_found", `未找到分叉消息节点：${fromMessageId}`, {
      fromMessageId,
    });
  }
  const prevBranch = resolveActiveBranch(conv);
  const inheritedCompaction = prevBranch?.compactionState ?? conv.compactionState;
  const inheritedPhase = prevBranch?.cognitivePhase ?? conv.cognitivePhase;
  const inheritedRevisionRounds = prevBranch?.revisionRounds ?? conv.revisionRounds;
  if (prevBranch && inheritedCompaction && !prevBranch.compactionState) {
    prevBranch.compactionState = cloneCompactionState(inheritedCompaction);
  }
  if (prevBranch && inheritedPhase && !prevBranch.cognitivePhase) {
    prevBranch.cognitivePhase = inheritedPhase;
  }
  if (prevBranch && inheritedRevisionRounds && !prevBranch.revisionRounds) {
    prevBranch.revisionRounds = { ...inheritedRevisionRounds };
  }
  if (conv.activeLeafId && !conv.branches.some((b) => b.leafId === conv.activeLeafId)) {
    const fallbackId = conv.branches.length === 0 ? "main" : `b-${conv.branches.length + 1}`;
    conv.branches.push({
      id: fallbackId,
      label: conv.branches.length === 0 ? "主线" : `分支 ${conv.branches.length + 1}`,
      leafId: conv.activeLeafId,
      at: now,
      ...(conv.lastDeltaSnapshot ? { lastDeltaSnapshot: conv.lastDeltaSnapshot } : {}),
      ...(inheritedCompaction
        ? { compactionState: cloneCompactionState(inheritedCompaction) }
        : {}),
      ...(inheritedPhase ? { cognitivePhase: inheritedPhase } : {}),
      ...(inheritedRevisionRounds ? { revisionRounds: { ...inheritedRevisionRounds } } : {}),
    });
  }
  conv.activeLeafId = fromMessageId;
  const branchNum = conv.branches.length + 1;
  const newId = `b-${branchNum}-${now.toString(36)}`;
  const inheritedDelta = prevBranch?.lastDeltaSnapshot ?? conv.lastDeltaSnapshot;
  const clonedCompaction = cloneCompactionState(inheritedCompaction);
  conv.branches.push({
    id: newId,
    label: label?.trim() || `分支 ${branchNum}`,
    leafId: fromMessageId,
    at: now,
    ...(inheritedDelta ? { lastDeltaSnapshot: inheritedDelta } : {}),
    ...(clonedCompaction ? { compactionState: clonedCompaction } : {}),
    ...(inheritedPhase ? { cognitivePhase: inheritedPhase } : {}),
    ...(inheritedRevisionRounds ? { revisionRounds: { ...inheritedRevisionRounds } } : {}),
  });
  conv.compactionState = undefined;
  conv.cognitivePhase = undefined;
  conv.revisionRounds = undefined;
  conv.activeBranchId = newId;
}

/** 按分支 id 切换活跃分支。 */
export function selectBranch(conv: ConversationFile, branchId: string): void {
  const target = conv.branches.find((b) => b.id === branchId);
  if (!target) {
    throw new AppError("input.not_found", `未找到对话分支：${branchId}`, { branchId });
  }
  if (target.leafId && !conv.nodes[target.leafId]) {
    throw new AppError("input.not_found", `未找到分支节点：${target.leafId}`, {
      leafId: target.leafId,
    });
  }
  conv.activeBranchId = target.id;
  conv.activeLeafId = target.leafId;
}

/** 切换活跃分支到指定叶节点（若该叶节点属于某分支则同步 activeBranchId）。 */
export function selectLeaf(conv: ConversationFile, leafId: string): void {
  if (leafId && !conv.nodes[leafId]) {
    throw new AppError("input.not_found", `未找到分支节点：${leafId}`, { leafId });
  }
  conv.activeLeafId = leafId;
  const matched = conv.branches.find((b) => b.leafId === leafId);
  conv.activeBranchId = matched?.id;
}

/** 列出当前对话的所有分支视图。 */
export function listBranches(conv: ConversationFile): ConversationBranchItem[] {
  const active = resolveActiveBranch(conv);
  return conv.branches.map((b) => ({
    id: b.id,
    leafId: b.leafId,
    label: b.label,
    at: b.at,
    active: active ? b.id === active.id : b.leafId === conv.activeLeafId,
  }));
}

/** 清理任何命名分支与当前活跃叶子均不可达的孤儿节点，防止压缩后会话文件持续膨胀。 */
function pruneUnreachableNodes(conv: ConversationFile): void {
  // 解析阶段检测到局部损坏时禁止自动裁剪，防止永久删除本可抢救的历史节点
  if (conv.parseWarnings?.length) return;
  const reachable = new Set<string>();
  const seeds = new Set<string>(conv.branches.map((b) => b.leafId).filter(Boolean));
  if (conv.activeLeafId) seeds.add(conv.activeLeafId);
  for (const seed of seeds) {
    let cursor: string | undefined = seed;
    while (cursor && !reachable.has(cursor)) {
      const node: AgentMessage | undefined = conv.nodes[cursor];
      if (!node) break;
      reachable.add(cursor);
      cursor = node.parentId;
    }
  }
  for (const id of Object.keys(conv.nodes)) {
    if (!reachable.has(id)) delete conv.nodes[id];
  }
}

/**
 * 用压缩后的摘要替换当前活跃路径的前缀，保留树中其他分支节点完好，并回收孤儿节点。
 * Copy-on-Write 保 ID：未被其他分支共享的尾部节点保留原 ID（避免前端消息与提案卡 ID 闪跳），
 * 仅当节点被其他分支共享时才按需克隆新 ID。
 */
export function replaceActiveBranchWithSummary(
  conv: ConversationFile,
  summaryNode: Extract<AgentMessage, { role: "summary" }>,
  keptSuffix: AgentMessage[],
  nextId: (prefix: string) => string,
): void {
  const activeBranch = resolveActiveBranch(conv);
  const otherReachable = new Set<string>();
  for (const branch of conv.branches) {
    if (activeBranch && branch.id === activeBranch.id) continue;
    let cursor: string | undefined = branch.leafId || undefined;
    while (cursor && !otherReachable.has(cursor)) {
      const node: AgentMessage | undefined = conv.nodes[cursor];
      if (!node) break;
      otherReachable.add(cursor);
      cursor = node.parentId;
    }
  }

  const cleanSummary: AgentMessage = {
    role: "summary",
    id: summaryNode.id,
    text: summaryNode.text,
    at: summaryNode.at,
    replaced: summaryNode.replaced,
    ...(conv.privateHistoryPhase ? { phase: conv.privateHistoryPhase, private: true } : {}),
    ...(summaryNode.pendingCards?.length ? { pendingCards: summaryNode.pendingCards } : {}),
  };
  conv.nodes[cleanSummary.id] = cleanSummary;
  let parentId: string = cleanSummary.id;
  for (const msg of keptSuffix) {
    const shared = otherReachable.has(msg.id);
    const nodeId = shared ? nextId(msg.role[0] ?? "m") : msg.id;
    const rebased: AgentMessage = { ...msg, id: nodeId, parentId };
    conv.nodes[nodeId] = rebased;
    parentId = nodeId;
  }
  conv.activeLeafId = parentId;
  if (activeBranch) {
    activeBranch.leafId = parentId;
    activeBranch.at = summaryNode.at;
    conv.activeBranchId = activeBranch.id;
  } else {
    conv.branches.push({ id: "main", label: "主线", leafId: parentId, at: summaryNode.at });
    conv.activeBranchId = "main";
  }
  pruneUnreachableNodes(conv);
}
