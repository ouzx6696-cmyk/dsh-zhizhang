/** Agent 会话动作（与外壳 controller 解耦，全链路显式绑定 conversationId）。 */
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import type {
  CognitivePhaseId,
  ConversationManageAction,
  SessionHandoffOptions,
  SessionNewOptions,
  Target,
} from "../../shared/views";
import { askConfirm } from "./confirm";
import { chatStore, emptyChat } from "./chatStore";
import { desktop } from "./desktop";
import { setDock } from "./layout";
import { desktopStore, scopeKey } from "./store";

function selectedTarget(): Target | null {
  return desktopStore.get().selected?.target ?? null;
}

function applyConversationView(
  view: Awaited<ReturnType<typeof desktop.sessionView>>,
  extra?: Partial<ReturnType<typeof chatStore.get>>,
): void {
  const activeBranchId =
    view.activeBranchId ?? view.branches.find((b) => b.active)?.id ?? view.branches[0]?.id ?? "";
  chatStore.set({
    conversationId: view.conversationId,
    title: view.title ?? "",
    ...(view.kind ? { kind: view.kind } : { kind: undefined }),
    ...(view.scopeRef ? { scopeRef: view.scopeRef } : { scopeRef: undefined }),
    archived: Boolean(view.archived),
    loadedSkills: view.loadedSkills ?? [],
    proposalDecisions: view.proposalDecisions ?? {},
    handoffFrom: view.handoffFrom ?? null,
    compactionEpoch: view.compactionEpoch ?? 0,
    activeLeafId: view.activeLeafId,
    activeBranchId,
    branches: view.branches,
    messages: view.messages,
    total: view.total,
    cacheTelemetry: view.cacheTelemetry,
    cognitivePhase: view.cognitivePhase ?? null,
    cognitivePhaseLabel: view.cognitivePhaseLabel ?? "",
    revisionRound: view.revisionRound ?? 0,
    maxRevisionRounds: view.maxRevisionRounds ?? 1,
    revisionCapReached:
      (view.maxRevisionRounds ?? 0) > 0 &&
      (view.revisionRound ?? 0) >= (view.maxRevisionRounds ?? 1),
    ...extra,
  });
  if (view.parseWarnings?.length) {
    notify({
      tone: "warning",
      text: C.agent.corruptHistoryWarning(view.parseWarnings.length),
      detail: view.parseWarnings.join("\n"),
    });
  }
}

let chatSeq = 0;

interface ChatCursor {
  scope: string;
  conversationId: string;
  seq: number;
}

function captureCursor(target: Target): ChatCursor {
  return {
    scope: scopeKey(target),
    conversationId: chatStore.get().conversationId,
    seq: chatSeq,
  };
}

function isSameScope(cursor: ChatCursor): boolean {
  const sel = selectedTarget();
  return sel !== null && scopeKey(sel) === cursor.scope && chatStore.get().scope === cursor.scope;
}

function isSameConversation(cursor: ChatCursor): boolean {
  return (
    isSameScope(cursor) &&
    cursor.seq === chatSeq &&
    (!cursor.conversationId || chatStore.get().conversationId === cursor.conversationId)
  );
}

export async function loadChat(
  target: Target,
  options?: { conversationId?: string; leafId?: string; branchId?: string },
): Promise<void> {
  const scope = scopeKey(target);
  const seq = ++chatSeq;
  chatStore.set({ ...emptyChat, scope });
  const [view, conversations] = await Promise.all([
    desktop.sessionView(target, options ?? {}),
    desktop.conversations(target),
  ]);
  const sel = selectedTarget();
  if (seq !== chatSeq || chatStore.get().scope !== scope || !sel || scopeKey(sel) !== scope) {
    return;
  }
  applyConversationView(view, {
    busy: view.busy,
    stream: view.stream,
    thinkingStream: view.thinkingStream ?? "",
    task: view.task ?? null,
    activeSubagents: view.activeSubagents,
    conversations,
  });
}

let localId = 0;

export function setCognitivePhase(phase: CognitivePhaseId | null): void {
  chatStore.set({
    cognitivePhase: phase,
    revisionCapReached: false,
  });
}

export async function sendMessage(
  text: string,
  skillCommand?: string,
  cognitivePhase?: CognitivePhaseId,
): Promise<boolean> {
  const target = selectedTarget();
  const value = text.trim();
  if (!target || !value) return false;
  if (chatStore.get().busy) {
    notify({ tone: "info", text: C.agent.busyGuard });
    return false;
  }
  const focus = desktopStore.get().focus;
  const cursor = captureCursor(target);
  const currentConvId = cursor.conversationId || undefined;
  // 明确的技能命令应由技能声明选态，避免沿用上次阶段拦截 /review 等跨态请求。
  const effectivePhase =
    cognitivePhase ?? (skillCommand ? undefined : (chatStore.get().cognitivePhase ?? undefined));
  const optimisticId = `local-${++localId}`;
  setDock(true);
  chatStore.set((chat) => ({
    busy: true,
    ended: null,
    ...(cognitivePhase ? { cognitivePhase, revisionCapReached: false } : {}),
    messages: [...chat.messages, { id: optimisticId, role: "user", text: value, at: Date.now() }],
    total: chat.total + 1,
  }));
  try {
    const { conversationId } = await desktop.send(target, {
      text: value,
      focus,
      ...(currentConvId ? { conversationId: currentConvId } : {}),
      ...(skillCommand ? { skillCommand } : {}),
      ...(effectivePhase ? { cognitivePhase: effectivePhase } : {}),
    });
    if (isSameConversation(cursor)) chatStore.set({ conversationId });
    return true;
  } catch (error) {
    if (isSameConversation(cursor)) {
      chatStore.set((chat) => {
        const hasOptimistic = chat.messages.some((m) => m.id === optimisticId);
        if (!hasOptimistic) return {};
        return {
          busy: false,
          messages: chat.messages.filter((m) => m.id !== optimisticId),
          total: Math.max(0, chat.total - 1),
        };
      });
    }
    throw error;
  }
}

export async function steerAssistant(text: string): Promise<boolean> {
  const target = selectedTarget();
  const value = text.trim();
  if (!target || !value) return false;
  const res = await desktop.steer(target, value, chatStore.get().conversationId || undefined);
  if (res.queued) notify({ tone: "info", text: C.agent.steeredToast });
  return res.queued;
}

export async function forkConversation(fromMessageId: string, label?: string): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const cursor = captureCursor(target);
  const view = await desktop.fork(target, fromMessageId, label, cursor.conversationId || undefined);
  if (!isSameConversation(cursor)) return;
  applyConversationView(view);
  notify({ tone: "success", text: C.agent.forkDone });
}

export async function switchBranch(branchId: string): Promise<void> {
  const target = selectedTarget();
  if (target) await loadChat(target, { conversationId: chatStore.get().conversationId, branchId });
}

export async function stopAssistant(): Promise<void> {
  const target = selectedTarget();
  if (target) await desktop.stop(target, chatStore.get().conversationId || undefined);
}

export async function newConversation(options?: SessionNewOptions): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const cursor = captureCursor(target);
  const item = await desktop.newConversation(target, options);
  if (!isSameScope(cursor)) return;
  await loadChat(target, { conversationId: item.id });
}

export async function manageConversation(action: ConversationManageAction): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const cursor = captureCursor(target);
  const conversations = await desktop.manageConversation(target, action);
  if (!isSameScope(cursor)) return;
  const curId = chatStore.get().conversationId;
  if (action.action === "delete" && action.conversationId === curId) {
    const next = conversations.find((c) => !c.archived) ?? conversations[0];
    if (next) await loadChat(target, { conversationId: next.id });
    else await newConversation();
    return;
  }
  chatStore.set({ conversations });
}

export async function recordProposalDecision(
  proposalId: string,
  decision: "pending" | "applying" | "applied" | "dismissed",
  target = selectedTarget(),
  conversationId = chatStore.get().conversationId,
): Promise<void> {
  if (!target || !conversationId || desktopStore.get().workspace?.readonly)
    throw new Error("请先打开可写会话");
  await desktop.manageConversation(target, {
    action: "decide_proposal",
    conversationId,
    proposalId,
    decision,
  });
  if (chatStore.get().conversationId === conversationId)
    chatStore.set((chat) => {
      const next = { ...chat.proposalDecisions };
      if (decision === "pending") delete next[proposalId];
      else next[proposalId] = decision;
      return { proposalDecisions: next };
    });
}

export async function handoffConversation(options?: SessionHandoffOptions): Promise<boolean> {
  const target = selectedTarget();
  if (!target || chatStore.get().actionPending) return false;
  const cursor = captureCursor(target);
  chatStore.set({ actionPending: "handoff" });
  try {
    const result = await desktop.handoffConversation(target, {
      ...(cursor.conversationId ? { conversationId: cursor.conversationId } : {}),
      ...options,
    });
    if (!isSameScope(cursor)) return false;
    await loadChat(target, { conversationId: result.conversation.id });
    return true;
  } finally {
    if (chatStore.get().actionPending === "handoff") chatStore.set({ actionPending: null });
  }
}

export async function openConversation(id: string): Promise<void> {
  const target = selectedTarget();
  if (target) await loadChat(target, { conversationId: id });
}

let usageSeq = 0;

export async function refreshUsage(): Promise<void> {
  const target = selectedTarget();
  const convId = chatStore.get().conversationId;
  if (!target || !convId) return;
  const scope = scopeKey(target);
  const seq = ++usageSeq;
  const usage = await desktop.contextUsage(target, convId);
  if (
    seq !== usageSeq ||
    chatStore.get().scope !== scope ||
    chatStore.get().conversationId !== convId
  ) {
    return;
  }
  chatStore.set({ usage, cacheTelemetry: usage.cacheTelemetry });
}

export async function compactConversation(): Promise<void> {
  const target = selectedTarget();
  if (!target || chatStore.get().actionPending || !(await askConfirm(C.agent.compactConfirm))) {
    return;
  }
  const cursor = captureCursor(target);
  const convId = cursor.conversationId || undefined;
  chatStore.set({ actionPending: "compact" });
  try {
    const result = await desktop.compact(target, undefined, convId);
    if (!isSameConversation(cursor)) return;
    if (result.tokensAfter >= result.tokensBefore) {
      notify({ tone: "info", text: W.compactUnchanged });
      return;
    }
    notify({ tone: "success", text: C.agent.compacted(result.tokensBefore, result.tokensAfter) });
    await loadChat(target, { ...(convId ? { conversationId: convId } : {}) });
    await refreshUsage();
  } finally {
    if (chatStore.get().actionPending === "compact") chatStore.set({ actionPending: null });
  }
}
