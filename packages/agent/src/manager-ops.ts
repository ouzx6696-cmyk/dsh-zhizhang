/** SessionManager 辅助操作：视图构建、类型推断、实时列表合并、会话治理与跨会话交接。 */
import { computeCacheTelemetry, type ModeTarget } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import type {
  ContextUsageView,
  ConversationItem,
  ConversationManageAction,
  RunningRow,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionSend,
  SessionView,
} from "./contracts.js";
import { buildHandoffSummary, type CompactCtx } from "./compact.js";
import {
  activeMessages,
  appendMessage,
  listBranches,
  resolveActiveBranch,
  resolveBranchCompactionState,
  selectBranch,
  selectLeaf,
} from "./history.js";
import { parseKind } from "./history-parse.js";
import { toChatMessages } from "./projection.js";
import { buildUserTurnText, type HostInjectedSkill } from "./prompt.js";
import type { SessionDeps, TargetState } from "./turn-runner.js";
import type { ConversationFile } from "./types.js";

export function buildSessionViewFromSlot<TTarget extends ModeTarget = ModeTarget>(
  state: TargetState<TTarget>,
  limit = 80,
  proposalKinds?: readonly string[],
): SessionView {
  const conv = state.conversation;
  const all = toChatMessages(activeMessages(conv), proposalKinds ? { proposalKinds } : undefined);
  const activeBranch = resolveActiveBranch(conv);
  const branchCompaction = resolveBranchCompactionState(conv);
  return {
    conversationId: conv.id,
    ...(conv.title ? { title: conv.title } : {}),
    ...(conv.kind ? { kind: conv.kind } : {}),
    ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
    ...(conv.archived ? { archived: true } : {}),
    ...(conv.loadedSkills?.length ? { loadedSkills: [...conv.loadedSkills] } : {}),
    ...(conv.proposalDecisions ? { proposalDecisions: { ...conv.proposalDecisions } } : {}),
    ...(conv.handoffFrom ? { handoffFrom: conv.handoffFrom } : {}),
    ...(branchCompaction ? { compactionEpoch: branchCompaction.epoch } : {}),
    activeLeafId: conv.activeLeafId,
    ...(activeBranch ? { activeBranchId: activeBranch.id } : {}),
    branches: listBranches(conv),
    messages: all.slice(-limit),
    total: all.length,
    busy: state.busy,
    stream: state.stream,
    ...(state.thinkingStream ? { thinkingStream: state.thinkingStream } : {}),
    ...(state.task ? { task: { ...state.task } } : {}),
    cacheTelemetry: computeCacheTelemetry(conv.usage),
    activeSubagents: [...state.activeSubagents.values()],
    ...(conv.parseWarnings?.length ? { parseWarnings: [...conv.parseWarnings] } : {}),
  };
}

export async function listSlotsWithRuntime<TTarget extends ModeTarget = ModeTarget>(
  deps: SessionDeps<TTarget>,
  states: ReadonlyMap<string, TargetState<TTarget>>,
  activeByTarget: ReadonlyMap<string, string>,
  keyOf: (target: TTarget) => string,
  target: TTarget,
): Promise<ConversationItem[]> {
  const tKey = keyOf(target);
  const items = await deps.store.list(target);
  const activeId = activeByTarget.get(tKey);
  const busyIds = new Set<string>();
  for (const s of states.values()) {
    if (keyOf(s.target) === tKey && s.busy) busyIds.add(s.conversation.id);
  }
  const existingIds = new Set(items.map((i) => i.id));
  const merged = items.map((item) => ({
    ...item,
    current: activeId ? item.id === activeId : item.current,
    ...(busyIds.has(item.id) ? { busy: true } : {}),
  }));
  for (const s of states.values()) {
    if (keyOf(s.target) !== tKey || existingIds.has(s.conversation.id)) continue;
    const conv = s.conversation;
    merged.unshift({
      id: conv.id,
      title: conv.title,
      updated: conv.updated,
      messages: activeMessages(conv).filter((m) => m.role === "user").length,
      current: activeId ? conv.id === activeId : false,
      ...(conv.kind ? { kind: conv.kind } : {}),
      ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
      ...(conv.archived ? { archived: true } : {}),
      ...(s.busy ? { busy: true } : {}),
    });
  }
  return merged;
}

export interface ManagerOpsHost<TTarget extends ModeTarget = ModeTarget> {
  deps: SessionDeps<TTarget>;
  states: Map<string, TargetState<TTarget>>;
  activeByTarget: Map<string, string>;
  keyOf(target: TTarget): string;
  slotKeyOf(target: TTarget, conversationId: string): string;
  nextId(prefix: string): string;
  createSlot(target: TTarget, conv: ConversationFile): TargetState<TTarget>;
  resolveSlot(target: TTarget, explicitId?: string): Promise<TargetState<TTarget>>;
  compactCtxFor(state: TargetState<TTarget>): CompactCtx;
  listWithRuntime(target: TTarget): Promise<ConversationItem[]>;
}

export function assertSlotIdle<TTarget extends ModeTarget = ModeTarget>(
  state: TargetState<TTarget> | undefined,
  actionLabel: string,
): void {
  if (state?.busy) {
    throw new AppError("gate.denied", `当前会话正在运行，请先停止再${actionLabel}`, { busy: true });
  }
}

export async function executeManageAction<TTarget extends ModeTarget = ModeTarget>(
  host: ManagerOpsHost<TTarget>,
  target: TTarget,
  action: ConversationManageAction,
): Promise<ConversationItem[]> {
  const sKey = host.slotKeyOf(target, action.conversationId);
  if (action.action === "delete") {
    assertSlotIdle(host.states.get(sKey), "删除");
    host.states.delete(sKey);
    const nextCurrentId = await host.deps.store.remove(target, action.conversationId);
    const tKey = host.keyOf(target);
    if (host.activeByTarget.get(tKey) === action.conversationId) {
      if (nextCurrentId) host.activeByTarget.set(tKey, nextCurrentId);
      else host.activeByTarget.delete(tKey);
    }
    return host.listWithRuntime(target);
  }
  const state = await host.resolveSlot(target, action.conversationId);
  if (action.action === "decide_proposal") {
    const nextMap: Record<string, "applied" | "dismissed"> = {
      ...(state.conversation.proposalDecisions ?? {}),
    };
    delete nextMap[action.proposalId];
    if (action.decision !== "pending") nextMap[action.proposalId] = action.decision;
    const keys = Object.keys(nextMap);
    if (keys.length > 2000) {
      for (const drop of keys.slice(0, keys.length - 2000)) delete nextMap[drop];
    }
    state.conversation.proposalDecisions = Object.keys(nextMap).length > 0 ? nextMap : undefined;
    await host.deps.store.save(state.conversation);
    return host.listWithRuntime(target);
  }
  assertSlotIdle(state, action.action === "rename" ? "重命名" : "归档");
  if (action.action === "rename") {
    state.conversation.title = action.title.trim();
  } else {
    state.conversation.archived = action.archived ? true : undefined;
  }
  state.conversation.updated = host.deps.clock.iso();
  await host.deps.store.save(state.conversation);
  return host.listWithRuntime(target);
}

export async function executeHandoff<TTarget extends ModeTarget = ModeTarget>(
  host: ManagerOpsHost<TTarget>,
  target: TTarget,
  source: TargetState<TTarget>,
  options: SessionHandoffOptions,
): Promise<SessionHandoffResult> {
  assertSlotIdle(source, "交接");
  const srcKey = host.slotKeyOf(target, source.conversation.id);
  const summary = await buildHandoffSummary(
    host.compactCtxFor(source),
    source.conversation,
    srcKey,
    { ...(options.instructions ? { instructions: options.instructions } : {}) },
  );
  const at = host.deps.clock.iso();
  const nextTitle =
    options.title?.trim() ||
    (source.conversation.title ? `${source.conversation.title}（续）` : "承接新会话");
  const nextKind = options.kind ?? source.conversation.kind;
  const nextScope = options.scopeRef ?? source.conversation.scopeRef;
  const created = await host.deps.store.create(target, {
    title: nextTitle,
    ...(nextKind ? { kind: nextKind } : {}),
    ...(nextScope ? { scopeRef: nextScope } : {}),
    handoffFrom: { fromConversationId: source.conversation.id, summary, at },
  });
  appendMessage(created, {
    role: "summary",
    id: host.nextId("s"),
    text: `【跨会话交接胶囊 · 承接自「${source.conversation.title || source.conversation.id}」】\n${summary}`,
    at: host.deps.clock.now(),
    replaced: 0,
  });
  await host.deps.store.save(created);
  host.createSlot(target, created);
  host.activeByTarget.set(host.keyOf(target), created.id);
  return {
    conversation: buildConversationItem(created),
    summary,
  };
}

export async function applyViewSelection<TTarget extends ModeTarget = ModeTarget>(
  deps: SessionDeps<TTarget>,
  state: TargetState<TTarget>,
  target: TTarget,
  options: { conversationId?: string; leafId?: string; branchId?: string; limit?: number },
): Promise<SessionView> {
  if (options.conversationId) {
    await deps.store.setCurrent(target, state.conversation.id).catch(() => undefined);
  }
  if (options.branchId && options.branchId !== resolveActiveBranch(state.conversation)?.id) {
    assertSlotIdle(state, "切换分支");
    selectBranch(state.conversation, options.branchId);
    await deps.store.save(state.conversation);
  } else if (options.leafId && options.leafId !== state.conversation.activeLeafId) {
    assertSlotIdle(state, "切换分支");
    selectLeaf(state.conversation, options.leafId);
    await deps.store.save(state.conversation);
  }
  return buildSessionViewFromSlot(state, options.limit, deps.modeSpec(target.mode).proposalKinds);
}

export function stampConversationTurnMeta(
  conv: ConversationFile,
  send: SessionSend,
  text: string,
  workspaceDelta: string | undefined,
  nextId: (prefix: string) => string,
  clock: SessionDeps["clock"],
  inferKind?: (skillCommand: string) => string | undefined,
  injectedSkill?: HostInjectedSkill,
): void {
  if (!conv.title) {
    conv.title = (send.skillCommand ? `/${send.skillCommand} ` : "") + text.slice(0, 22);
  }
  if (!conv.kind && send.skillCommand) {
    const inferred = parseKind(inferKind?.(send.skillCommand));
    if (inferred) conv.kind = inferred;
  }
  if (injectedSkill) {
    const existing = conv.loadedSkills ?? [];
    conv.loadedSkills = [...existing.filter((id) => id !== injectedSkill.id), injectedSkill.id];
  }
  if (!conv.scopeRef && send.focus && (send.focus.chapter || send.focus.article)) {
    conv.scopeRef = {
      ...(send.focus.chapter ? { chapterId: send.focus.chapter } : {}),
      ...(send.focus.article ? { articleId: send.focus.article } : {}),
    };
  }
  appendMessage(conv, {
    role: "user",
    id: nextId("u"),
    text: buildUserTurnText({
      text,
      ...(send.skillCommand ? { skillCommand: send.skillCommand } : {}),
      ...(injectedSkill ? { injectedSkill } : {}),
      ...(send.focus ? { focus: send.focus } : {}),
      ...(workspaceDelta ? { workspaceDelta } : {}),
    }),
    at: clock.now(),
  });
  conv.updated = clock.iso();
}

export function buildConversationItem(conv: ConversationFile): ConversationItem {
  return {
    id: conv.id,
    title: conv.title,
    updated: conv.updated,
    messages: 0,
    current: true,
    ...(conv.kind ? { kind: conv.kind } : {}),
    ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
  };
}

export function buildUsageView(
  conv: ConversationFile,
  tokens: number,
  window: number,
  compactAt: number,
  messages: number,
): ContextUsageView {
  return {
    tokens,
    window,
    percent: Math.min(100, Math.round((tokens / window) * 100)),
    messages,
    compactAt,
    cacheTelemetry: computeCacheTelemetry(conv.usage),
  };
}

export function collectRunningRows<TTarget extends ModeTarget = ModeTarget>(
  states: ReadonlyMap<string, TargetState<TTarget>>,
): RunningRow<TTarget>[] {
  return [...states.values()]
    .filter((s) => s.busy)
    .map((s) => ({
      target: s.target,
      conversationId: s.conversation.id,
      source: "agent" as const,
      since: s.since,
      ...(s.activeSubagents.size > 0 ? { subagents: s.activeSubagents.size } : {}),
    }));
}

export function collectStopKeys<TTarget extends ModeTarget = ModeTarget>(
  target: TTarget,
  conversationId: string | undefined,
  states: ReadonlyMap<string, TargetState<TTarget>>,
  pendingSetups: ReadonlyMap<string, Promise<unknown>>,
  keyOf: (t: TTarget) => string,
  slotKeyOf: (t: TTarget, id: string) => string,
): string[] {
  if (conversationId) return [slotKeyOf(target, conversationId)];
  const tKey = keyOf(target);
  const prefix = `${tKey}#`;
  const keys = new Set<string>();
  for (const [k, s] of states.entries()) {
    if (keyOf(s.target) === tKey && s.busy) keys.add(k);
  }
  for (const k of pendingSetups.keys()) {
    if (k.startsWith(prefix)) keys.add(k);
  }
  return [...keys];
}

export async function disposeAllSlots<TTarget extends ModeTarget = ModeTarget>(
  states: Map<string, TargetState<TTarget>>,
  activeByTarget: Map<string, string>,
  pendingSetups: ReadonlyMap<string, Promise<unknown>>,
  pendingStops: Set<string>,
): Promise<void> {
  for (const key of pendingSetups.keys()) pendingStops.add(key);
  for (const state of states.values()) state.controller?.abort();
  await Promise.allSettled([...pendingSetups.values()]);
  for (const state of states.values()) state.controller?.abort();
  await Promise.allSettled([...states.values()].map((s) => s.pending));
  states.clear();
  activeByTarget.clear();
}
