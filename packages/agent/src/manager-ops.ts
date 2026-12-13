/** SessionManager 辅助操作：视图构建、类型推断、实时列表合并、会话治理与跨会话交接。 */
import { computeCacheTelemetry, type ModeAgentSpec, type ModeTarget } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import type {
  CognitivePhaseId,
  ContextUsageView,
  ConversationItem,
  ConversationManageAction,
  RunningRow,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionSend,
  SessionView,
} from "./contracts.js";
import { conversationDraft, publishCheckpoint } from "./checkpoint.js";
import { buildHandoffSummary, type CompactCtx } from "./compact.js";
import {
  activeMessages,
  appendMessage,
  listBranches,
  resolveActiveBranch,
  resolveBranchCognitivePhase,
  resolveBranchCompactionState,
  resolveBranchRevisionRounds,
  selectBranch,
  selectLeaf,
  setBranchCognitivePhase,
  setBranchRevisionRounds,
} from "./history.js";
import { parseKind } from "./history-parse.js";
import { findPhasePolicy } from "./phase.js";
import { toChatMessages } from "./projection.js";
import { buildUserTurnText, type HostInjectedSkill } from "./prompt.js";
import type { SessionDeps, TargetState } from "./turn-runner.js";
import type { ConversationFile } from "./types.js";

function currentRevisionRoundForView(conv: ConversationFile): number | undefined {
  const rounds = resolveBranchRevisionRounds(conv);
  if (!rounds) return undefined;
  const preferredKey = conv.scopeRef?.chapterId ?? conv.scopeRef?.articleId;
  if (preferredKey && rounds[preferredKey] !== undefined) return rounds[preferredKey];
  const values = Object.values(rounds);
  return values.length > 0 ? values[values.length - 1] : undefined;
}

export function buildSessionViewFromSlot<TTarget extends ModeTarget = ModeTarget>(
  state: TargetState<TTarget>,
  limit = 80,
  modeSpec?: Pick<ModeAgentSpec, "proposalKinds" | "phases">,
): SessionView {
  const conv = state.conversation;
  const proposalKinds = modeSpec?.proposalKinds;
  const all = toChatMessages(activeMessages(conv), proposalKinds ? { proposalKinds } : undefined);
  const activeBranch = resolveActiveBranch(conv);
  const branchCompaction = resolveBranchCompactionState(conv);
  const cognitivePhase = resolveBranchCognitivePhase(conv);
  const phasePolicy = findPhasePolicy(modeSpec?.phases, cognitivePhase);
  const maxRevisionRounds = phasePolicy?.maxRevisionRounds;
  const revisionRound =
    maxRevisionRounds !== undefined ? currentRevisionRoundForView(conv) : undefined;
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
    ...(cognitivePhase ? { cognitivePhase } : {}),
    ...(phasePolicy?.label ? { cognitivePhaseLabel: phasePolicy.label } : {}),
    ...(revisionRound !== undefined ? { revisionRound } : {}),
    ...(maxRevisionRounds !== undefined ? { maxRevisionRounds } : {}),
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
  const phaseById = new Map<string, CognitivePhaseId>();
  for (const s of states.values()) {
    if (keyOf(s.target) !== tKey) continue;
    if (s.busy) busyIds.add(s.conversation.id);
    const phase = resolveBranchCognitivePhase(s.conversation);
    if (phase) phaseById.set(s.conversation.id, phase);
  }
  const existingIds = new Set(items.map((i) => i.id));
  const merged = items.map((item) => {
    const phase = phaseById.get(item.id) ?? item.cognitivePhase;
    return {
      ...item,
      current: activeId ? item.id === activeId : item.current,
      ...(phase ? { cognitivePhase: phase } : {}),
      ...(busyIds.has(item.id) ? { busy: true } : {}),
    };
  });
  for (const s of states.values()) {
    if (keyOf(s.target) !== tKey || existingIds.has(s.conversation.id)) continue;
    const conv = s.conversation;
    const phase = resolveBranchCognitivePhase(conv);
    merged.unshift({
      id: conv.id,
      title: conv.title,
      updated: conv.updated,
      messages: activeMessages(conv).filter((m) => m.role === "user").length,
      current: activeId ? conv.id === activeId : false,
      ...(conv.kind ? { kind: conv.kind } : {}),
      ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
      ...(phase ? { cognitivePhase: phase } : {}),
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
    const nextCurrentId = await host.deps.store.remove(target, action.conversationId);
    host.states.delete(sKey);
    const tKey = host.keyOf(target);
    if (host.activeByTarget.get(tKey) === action.conversationId) {
      if (nextCurrentId) host.activeByTarget.set(tKey, nextCurrentId);
      else host.activeByTarget.delete(tKey);
    }
    return host.listWithRuntime(target);
  }
  const state = await host.resolveSlot(target, action.conversationId);
  const draft = conversationDraft(state.conversation);
  if (action.action === "decide_proposal") {
    const nextMap: Record<string, "applying" | "applied" | "dismissed"> = {
      ...(state.conversation.proposalDecisions ?? {}),
    };
    const current = Object.hasOwn(nextMap, action.proposalId)
      ? nextMap[action.proposalId]
      : "pending";
    if (current === action.decision && current !== "applying") return host.listWithRuntime(target);
    if (
      action.proposalId === "__proto__" ||
      current === "applied" ||
      (current === "applying" && action.decision !== "applied") ||
      (current === "dismissed" && action.decision !== "pending") ||
      (current === "pending" && Object.keys(nextMap).length >= 2000)
    ) {
      throw new AppError(
        "storage.conflict",
        "提案状态已变化或会话记录已满，请刷新并核对作品，避免重复执行",
      );
    }
    delete nextMap[action.proposalId];
    if (action.decision !== "pending") nextMap[action.proposalId] = action.decision;
    draft.proposalDecisions = Object.keys(nextMap).length ? nextMap : undefined;
    await publishCheckpoint(host.deps.store, state, draft);
    return host.listWithRuntime(target);
  }
  assertSlotIdle(state, action.action === "rename" ? "重命名" : "归档");
  if (action.action === "rename") {
    draft.title = action.title.trim();
  } else {
    draft.archived = action.archived ? true : undefined;
  }
  draft.updated = host.deps.clock.iso();
  await publishCheckpoint(host.deps.store, state, draft);
  return host.listWithRuntime(target);
}

export async function executeHandoff<TTarget extends ModeTarget = ModeTarget>(
  host: ManagerOpsHost<TTarget>,
  target: TTarget,
  source: TargetState<TTarget>,
  options: SessionHandoffOptions,
  signal: AbortSignal,
): Promise<SessionHandoffResult> {
  signal.throwIfAborted();
  const srcKey = host.slotKeyOf(target, source.conversation.id);
  const summary = await buildHandoffSummary(
    host.compactCtxFor(source),
    conversationDraft(source.conversation),
    srcKey,
    { signal, ...(options.instructions ? { instructions: options.instructions } : {}) },
  );
  signal.throwIfAborted();
  const at = host.deps.clock.iso();
  const nextTitle =
    options.title?.trim() ||
    (source.conversation.title ? `${source.conversation.title}（续）` : "承接新会话");
  const nextKind = options.kind ?? source.conversation.kind;
  const nextScope = options.scopeRef ?? source.conversation.scopeRef;
  const nextPhase = options.cognitivePhase ?? resolveBranchCognitivePhase(source.conversation);
  const created = await host.deps.store.create(
    target,
    {
      title: nextTitle,
      ...(nextKind ? { kind: nextKind } : {}),
      ...(nextScope ? { scopeRef: nextScope } : {}),
      ...(nextPhase ? { cognitivePhase: nextPhase } : {}),
      handoffFrom: { fromConversationId: source.conversation.id, summary, at },
    },
    (draft) => {
      signal.throwIfAborted();
      appendMessage(draft, {
        role: "summary",
        id: host.nextId("s"),
        text: `【跨会话交接胶囊 · 承接自「${source.conversation.title || source.conversation.id}」】\n${summary}`,
        at: host.deps.clock.now(),
        replaced: 0,
      });
    },
  );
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
  const selectByBranch =
    options.branchId && options.branchId !== resolveActiveBranch(state.conversation)?.id;
  const selectByLeaf = options.leafId && options.leafId !== state.conversation.activeLeafId;
  if (selectByBranch || selectByLeaf) {
    assertSlotIdle(state, "切换分支");
    const draft = conversationDraft(state.conversation);
    if (selectByBranch && options.branchId) selectBranch(draft, options.branchId);
    else if (options.leafId) selectLeaf(draft, options.leafId);
    await publishCheckpoint(deps.store, state, draft, Boolean(options.conversationId));
  } else if (options.conversationId) await deps.store.setCurrent(target, state.conversation.id);
  return buildSessionViewFromSlot(state, options.limit, deps.modeSpec(target.mode));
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
  turnMeta?: {
    deltaSnapshot?: string;
    cognitivePhase?: CognitivePhaseId;
    phaseDirective?: string;
    resetRevisionRounds?: boolean;
  },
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
  if (turnMeta?.deltaSnapshot !== undefined) {
    const activeBranch = resolveActiveBranch(conv);
    conv.lastDeltaSnapshot = turnMeta.deltaSnapshot;
    if (activeBranch) activeBranch.lastDeltaSnapshot = turnMeta.deltaSnapshot;
  }
  if (turnMeta?.cognitivePhase !== undefined) {
    setBranchCognitivePhase(conv, turnMeta.cognitivePhase);
  }
  if (turnMeta?.resetRevisionRounds) {
    setBranchRevisionRounds(conv, undefined);
  }
  appendMessage(conv, {
    role: "user",
    id: nextId("u"),
    text: buildUserTurnText({
      text,
      ...(send.skillCommand ? { skillCommand: send.skillCommand } : {}),
      ...(injectedSkill ? { injectedSkill } : {}),
      ...(turnMeta?.phaseDirective ? { phaseDirective: turnMeta.phaseDirective } : {}),
      ...(send.focus ? { focus: send.focus } : {}),
      ...(workspaceDelta ? { workspaceDelta } : {}),
    }),
    at: clock.now(),
  });
  conv.updated = clock.iso();
}

export function buildConversationItem(conv: ConversationFile): ConversationItem {
  const phase = resolveBranchCognitivePhase(conv);
  return {
    id: conv.id,
    title: conv.title,
    updated: conv.updated,
    messages: activeMessages(conv).filter((m) => m.role === "user").length,
    current: true,
    ...(conv.kind ? { kind: conv.kind } : {}),
    ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
    ...(phase ? { cognitivePhase: phase } : {}),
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
