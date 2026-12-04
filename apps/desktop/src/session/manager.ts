/**
 * V4.0 统一 PI Agent 会话管理器：
 *  - 4 层 KV-Cache 字节稳定前缀引擎（Tier 0/1 冻结，Tier 2 分支级 <workspace_delta>，Tier 3 焦点尾注）；
 *  - PI Tree Session（显式 activeBranchId 追踪、任意节点 Fork 分叉与分支切换）；
 *  - Mid-Stream Steering（执行中实时纠偏注入）；
 *  - 专家子代理委派（含 Shared-Prefix Fan-Out）与缓存命中率实时遥测。
 */
import { randomBytes } from "node:crypto";
import { computeCacheTelemetry } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import { normalizePathKey } from "@zhizhang/core/fs";
import { createSerialRunner } from "@zhizhang/core/lock";
import type { SessionEvent } from "../shared/events.js";
import type {
  CompactResult,
  ContextUsageView,
  ConversationItem,
  RunningRow,
  SessionSend,
  SessionView,
  Target,
} from "../shared/views.js";
import { compactConversation, type CompactOptions } from "./compact.js";
import {
  activeMessages,
  appendMessage,
  forkAtMessage,
  listBranches,
  resolveActiveBranch,
  selectBranch,
  selectLeaf,
} from "./history.js";
import {
  buildStableSystemPrompt,
  computeWorkspaceDelta,
  previewSystemPrompt,
} from "./prefix-engine.js";
import { contextTokens, toChatMessages } from "./projection.js";
import { buildUserTurnText } from "./prompt.js";
import { createSubagentRunner } from "./subagent-runner.js";
import { toolSpecs } from "./tools.js";
import {
  runSessionTurn,
  type SessionDeps,
  type TargetState,
  type TurnRunnerHost,
} from "./turn-runner.js";
import { createUniversalTools } from "./universal-tools.js";

export { toChatMessages } from "./projection.js";
export type { AgentBinding, SessionDeps } from "./turn-runner.js";

const DEFAULT_VIEW_LIMIT = 80;
const MAX_CACHED_STATES = 16;

const keyOf = (target: Target) => `${target.mode}:${normalizePathKey(target.path)}`;

export function createSessionManager(deps: SessionDeps) {
  const states = new Map<string, TargetState>();
  const pendingStops = new Set<string>();
  const pendingSetups = new Map<string, Promise<unknown>>();
  const serial = createSerialRunner();
  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}${deps.clock.now().toString(36)}${idCounter.toString(36)}${randomBytes(2).toString("hex")}`;
  };

  const subagents = createSubagentRunner({
    clock: deps.clock,
    gateway: deps.gateway,
    port: deps.port,
    bindingForTier: deps.bindingForTier,
    modeSpec: deps.modeSpec,
    skillRoots: deps.skillRoots,
    baseToolCtx: deps.toolCtx,
    nextId,
    keyOf,
    ...(deps.fanOutStaggerMs !== undefined ? { staggerMs: deps.fanOutStaggerMs } : {}),
  });

  function evictIdleStates(): void {
    if (states.size <= MAX_CACHED_STATES) return;
    for (const [k, s] of states) {
      if (states.size <= MAX_CACHED_STATES) break;
      if (!s.busy) states.delete(k);
    }
  }

  async function stateFor(target: Target): Promise<TargetState> {
    const key = keyOf(target);
    const hit = states.get(key);
    if (hit) {
      states.delete(key);
      states.set(key, hit);
      return hit;
    }
    const conversation = await deps.store.current(target);
    const state: TargetState = {
      target,
      conversation,
      busy: false,
      stream: "",
      thinkingStream: "",
      since: deps.clock.iso(),
      activeSubagents: new Map(),
      steeringQueue: [],
    };
    states.set(key, state);
    evictIdleStates();
    return state;
  }

  function emit(state: TargetState, event: SessionEvent): void {
    deps.emit({
      kind: "session",
      target: state.target,
      conversationId: state.conversation.id,
      event,
    });
  }

  function setBusy(state: TargetState, busy: boolean): void {
    state.busy = busy;
    if (busy) state.since = deps.clock.iso();
    emit(state, { type: "busy", busy });
    deps.onBusyChange?.();
  }

  function compactThreshold(window: number): number {
    const settings = deps.context();
    const byPercent = Math.floor((window * settings.triggerPercent) / 100);
    return settings.budget > 0 ? Math.min(byPercent, settings.budget) : byPercent;
  }

  const prefixDeps = {
    modeSpec: deps.modeSpec,
    skillRoots: deps.skillRoots,
    toolCtx: deps.toolCtx,
    preferences: deps.preferences,
    readonly: deps.readonly,
    collaborationMode: deps.collaborationMode,
  };

  function leadToolSpecs(target: Target) {
    const modeSpec = deps.modeSpec(target.mode);
    return toolSpecs([...modeSpec.tools("lead", target), ...createUniversalTools(target.mode)]);
  }

  async function runCompact(
    state: TargetState,
    system: string,
    options?: CompactOptions,
  ): Promise<CompactResult> {
    return compactConversation(
      {
        clock: deps.clock,
        store: deps.store,
        gateway: deps.gateway,
        port: deps.port,
        binding: () => deps.bindingForTier("fast"),
        context: deps.context,
        nextId,
        emit: (event) => emit(state, event),
      },
      state.conversation,
      keyOf(state.target),
      system,
      options,
    );
  }

  function buildSessionView(state: TargetState, limit = DEFAULT_VIEW_LIMIT): SessionView {
    const all = toChatMessages(activeMessages(state.conversation));
    const activeBranch = resolveActiveBranch(state.conversation);
    return {
      conversationId: state.conversation.id,
      activeLeafId: state.conversation.activeLeafId,
      ...(activeBranch ? { activeBranchId: activeBranch.id } : {}),
      branches: listBranches(state.conversation),
      messages: all.slice(-limit),
      total: all.length,
      busy: state.busy,
      stream: state.stream,
      ...(state.thinkingStream ? { thinkingStream: state.thinkingStream } : {}),
      ...(state.task ? { task: { ...state.task } } : {}),
      cacheTelemetry: computeCacheTelemetry(state.conversation.usage),
      activeSubagents: [...state.activeSubagents.values()],
    };
  }

  const runnerHost: TurnRunnerHost = {
    deps,
    subagents,
    keyOf,
    nextId,
    emit,
    setBusy,
    compactThreshold,
    runCompact,
  };

  return {
    async view(
      target: Target,
      options: { conversationId?: string; leafId?: string; branchId?: string; limit?: number } = {},
    ): Promise<SessionView> {
      return serial(keyOf(target), async () => {
        const state = await stateFor(target);
        if (options.conversationId && options.conversationId !== state.conversation.id) {
          if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再切换对话");
          state.conversation = await deps.store.select(target, options.conversationId);
        }
        if (options.branchId && options.branchId !== resolveActiveBranch(state.conversation)?.id) {
          if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再切换分支");
          selectBranch(state.conversation, options.branchId);
          await deps.store.save(state.conversation);
        } else if (options.leafId && options.leafId !== state.conversation.activeLeafId) {
          if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再切换分支");
          selectLeaf(state.conversation, options.leafId);
          await deps.store.save(state.conversation);
        }
        return buildSessionView(state, options.limit);
      });
    },

    async send(target: Target, send: SessionSend): Promise<{ conversationId: string }> {
      const text = send.text.trim();
      if (!text) throw new AppError("input.invalid", "消息不能为空", { field: "text" });
      const key = keyOf(target);
      pendingStops.delete(key);
      const setup = serial(key, async () => {
        const state = await stateFor(target);
        if (state.busy) {
          throw new AppError("gate.denied", "代理正在执行中，可直接发送实时纠偏或先停止", {
            busy: true,
          });
        }
        deps.bindingForTier("primary");
        const conv = state.conversation;
        if (pendingStops.delete(key)) {
          emit(state, { type: "end", reason: "cancelled" });
          setBusy(state, false);
          return { conversationId: conv.id };
        }
        const { system, freshlyFrozen } = await buildStableSystemPrompt(prefixDeps, conv);
        const workspaceDelta = await computeWorkspaceDelta(prefixDeps, conv, { freshlyFrozen });
        if (pendingStops.delete(key)) {
          emit(state, { type: "end", reason: "cancelled" });
          setBusy(state, false);
          return { conversationId: conv.id };
        }
        if (!conv.title) {
          conv.title = (send.skillCommand ? `/${send.skillCommand} ` : "") + text.slice(0, 22);
        }
        appendMessage(conv, {
          role: "user",
          id: nextId("u"),
          text: buildUserTurnText({
            text,
            ...(send.skillCommand ? { skillCommand: send.skillCommand } : {}),
            ...(send.focus ? { focus: send.focus } : {}),
            ...(workspaceDelta ? { workspaceDelta } : {}),
          }),
          at: deps.clock.now(),
        });
        conv.updated = deps.clock.iso();
        await deps.store.save(conv);
        if (pendingStops.delete(key)) {
          emit(state, { type: "end", reason: "cancelled" });
          setBusy(state, false);
          return { conversationId: conv.id };
        }
        const controller = new AbortController();
        state.controller = controller;
        setBusy(state, true);
        state.pending = runSessionTurn(runnerHost, state, send, system, controller.signal);
        return { conversationId: conv.id };
      });
      pendingSetups.set(key, setup);
      try {
        return await setup;
      } finally {
        if (pendingSetups.get(key) === setup) pendingSetups.delete(key);
      }
    },

    async steer(target: Target, text: string): Promise<{ queued: boolean }> {
      const clean = text.trim();
      if (!clean) throw new AppError("input.invalid", "纠偏指令不能为空", { field: "text" });
      const state = states.get(keyOf(target));
      if (!state || !state.busy) {
        return { queued: false };
      }
      state.steeringQueue.push(clean);
      return { queued: true };
    },

    async fork(target: Target, fromMessageId: string, label?: string): Promise<SessionView> {
      return serial(keyOf(target), async () => {
        const state = await stateFor(target);
        if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再分叉对话");
        forkAtMessage(state.conversation, fromMessageId, label, deps.clock.now());
        state.conversation.updated = deps.clock.iso();
        await deps.store.save(state.conversation);
        return buildSessionView(state);
      });
    },

    async stop(target: Target): Promise<void> {
      const key = keyOf(target);
      if (pendingSetups.has(key)) pendingStops.add(key);
      const state = states.get(key);
      state?.controller?.abort();
      await pendingSetups.get(key)?.catch(() => undefined);
      await states.get(key)?.pending;
    },

    async list(target: Target): Promise<ConversationItem[]> {
      return deps.store.list(target);
    },

    async newConversation(target: Target): Promise<ConversationItem> {
      return serial(keyOf(target), async () => {
        const state = await stateFor(target);
        if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再开新对话");
        state.conversation = await deps.store.create(target);
        state.task = undefined;
        state.activeSubagents.clear();
        const conv = state.conversation;
        return {
          id: conv.id,
          title: conv.title,
          updated: conv.updated,
          messages: 0,
          current: true,
        };
      });
    },

    async usage(target: Target): Promise<ContextUsageView> {
      const state = await stateFor(target);
      const binding = deps.bindingForTier("primary");
      const msgs = activeMessages(state.conversation);
      const system = await previewSystemPrompt(prefixDeps, state.conversation);
      const specs = leadToolSpecs(target);
      const tokens = contextTokens(system, msgs, specs, binding.model);
      return {
        tokens,
        window: binding.contextWindow,
        percent: Math.min(100, Math.round((tokens / binding.contextWindow) * 100)),
        messages: msgs.length,
        compactAt: compactThreshold(binding.contextWindow),
        cacheTelemetry: computeCacheTelemetry(state.conversation.usage),
      };
    },

    async compact(target: Target, instructions?: string): Promise<CompactResult> {
      return serial(keyOf(target), async () => {
        const state = await stateFor(target);
        if (state.busy) throw new AppError("gate.denied", "代理正在回复，稍后再压缩");
        const binding = deps.bindingForTier("primary");
        const { system } = await buildStableSystemPrompt(prefixDeps, state.conversation);
        return runCompact(state, system, {
          ...(instructions ? { instructions } : {}),
          force: true,
          tools: leadToolSpecs(target),
          model: binding.model,
        });
      });
    },

    running(): RunningRow[] {
      return [...states.values()]
        .filter((s) => s.busy)
        .map((s) => ({
          target: s.target,
          source: "agent" as const,
          since: s.since,
          ...(s.activeSubagents.size > 0 ? { subagents: s.activeSubagents.size } : {}),
        }));
    },

    async idle(target: Target): Promise<void> {
      await states.get(keyOf(target))?.pending;
    },

    async dispose(): Promise<void> {
      for (const key of pendingSetups.keys()) pendingStops.add(key);
      for (const state of states.values()) state.controller?.abort();
      await Promise.allSettled([...pendingSetups.values()]);
      for (const state of states.values()) state.controller?.abort();
      await Promise.allSettled([...states.values()].map((s) => s.pending));
      states.clear();
    },
  };
}

export type SessionManager = ReturnType<typeof createSessionManager>;
