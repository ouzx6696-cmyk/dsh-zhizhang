/**
 * V4.1 统一 PI Agent 多会话隔离管理器：
 *  - 按 (target, conversationId) 独立维护运行时槽，同书多会话互不串台、互不阻塞；
 *  - 全链路支持显式 conversationId（缺省平滑回落 activeByTarget / current.json）；
 *  - 支持结构化纪元压缩（compact）、会话治理（manage）与跨会话交接（handoff）。
 */
import { randomBytes } from "node:crypto";
import { AppError } from "@zhizhang/core/errors";
import { normalizePathKey } from "@zhizhang/core/fs";
import { createSerialRunner } from "@zhizhang/core/lock";
import type { SessionEvent } from "../shared/events.js";
import type {
  CompactResult,
  ContextUsageView,
  ConversationItem,
  ConversationManageAction,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionNewOptions,
  SessionSend,
  SessionView,
  Target,
} from "../shared/views.js";
import { compactConversation, type CompactOptions } from "./compact.js";
import { activeMessages, forkAtMessage } from "./history.js";
import {
  applyViewSelection,
  assertSlotIdle,
  buildConversationItem,
  buildSessionViewFromSlot,
  buildUsageView,
  collectRunningRows,
  collectStopKeys,
  disposeAllSlots,
  executeHandoff,
  executeManageAction,
  listSlotsWithRuntime,
  stampConversationTurnMeta,
} from "./manager-ops.js";
import {
  buildStableSystemPrompt,
  computeWorkspaceDelta,
  previewSystemPrompt,
} from "./prefix-engine.js";
import { contextTokens } from "./projection.js";
import { createSubagentRunner } from "./subagent-runner.js";
import { toolSpecs } from "./tools.js";
import {
  runSessionTurn,
  type SessionDeps,
  type TargetState,
  type TurnRunnerHost,
} from "./turn-runner.js";
import type { ConversationFile } from "./types.js";
import { createUniversalTools } from "./universal-tools.js";

export { toChatMessages } from "./projection.js";
export type { AgentBinding, SessionDeps } from "./turn-runner.js";

const MAX_CACHED_SLOTS = 32;
const keyOf = (target: Target) => `${target.mode}:${normalizePathKey(target.path)}`;
const slotKeyOf = (target: Target, conversationId: string) => `${keyOf(target)}#${conversationId}`;

export function createSessionManager(deps: SessionDeps) {
  const states = new Map<string, TargetState>();
  const activeByTarget = new Map<string, string>();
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

  function evictIdleSlots(): void {
    if (states.size <= MAX_CACHED_SLOTS) return;
    for (const [k, s] of states) {
      if (states.size <= MAX_CACHED_SLOTS) break;
      if (!s.busy && activeByTarget.get(keyOf(s.target)) !== s.conversation.id) states.delete(k);
    }
  }

  function createSlot(target: Target, conversation: ConversationFile): TargetState {
    const slot: TargetState = {
      target,
      conversation,
      busy: false,
      stream: "",
      thinkingStream: "",
      since: deps.clock.iso(),
      activeSubagents: new Map(),
      steeringQueue: [],
    };
    states.set(slotKeyOf(target, conversation.id), slot);
    evictIdleSlots();
    return slot;
  }

  async function resolveSlot(target: Target, explicitId?: string): Promise<TargetState> {
    const tKey = keyOf(target);
    const id = explicitId || activeByTarget.get(tKey);
    if (id) {
      const sKey = slotKeyOf(target, id);
      const hit = states.get(sKey);
      if (hit) {
        states.delete(sKey);
        states.set(sKey, hit);
        return hit;
      }
      if (explicitId) return createSlot(target, await deps.store.open(target, explicitId));
      try {
        return createSlot(target, await deps.store.open(target, id));
      } catch {
        activeByTarget.delete(tKey);
      }
    }
    const conv = await deps.store.current(target);
    activeByTarget.set(tKey, conv.id);
    return states.get(slotKeyOf(target, conv.id)) ?? createSlot(target, conv);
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

  const leadToolSpecs = (target: Target) =>
    toolSpecs([
      ...deps.modeSpec(target.mode).tools("lead", target),
      ...createUniversalTools(target.mode),
    ]);

  const compactCtxFor = (state: TargetState) => ({
    clock: deps.clock,
    store: deps.store,
    gateway: deps.gateway,
    port: deps.port,
    binding: () => deps.bindingForTier("fast"),
    context: deps.context,
    nextId,
    emit: (event: SessionEvent) => emit(state, event),
  });

  const runCompact = (state: TargetState, system: string, options?: CompactOptions) =>
    compactConversation(
      compactCtxFor(state),
      state.conversation,
      slotKeyOf(state.target, state.conversation.id),
      system,
      options,
    );

  const listWithRuntime = (target: Target) =>
    listSlotsWithRuntime(deps, states, activeByTarget, keyOf, target);

  const opsHost = {
    deps,
    states,
    activeByTarget,
    keyOf,
    slotKeyOf,
    nextId,
    createSlot,
    resolveSlot,
    compactCtxFor,
    listWithRuntime,
  };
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
      const state = await resolveSlot(target, options.conversationId);
      return serial(slotKeyOf(target, state.conversation.id), async () => {
        activeByTarget.set(keyOf(target), state.conversation.id);
        return applyViewSelection(deps, state, target, options);
      });
    },

    async send(target: Target, send: SessionSend): Promise<{ conversationId: string }> {
      const text = send.text.trim();
      if (!text) throw new AppError("input.invalid", "消息不能为空", { field: "text" });
      const state = await resolveSlot(target, send.conversationId);
      const sKey = slotKeyOf(target, state.conversation.id);
      pendingStops.delete(sKey);
      const cancelIfStopped = (convId: string) => {
        if (!pendingStops.delete(sKey)) return null;
        emit(state, { type: "end", reason: "cancelled" });
        setBusy(state, false);
        return { conversationId: convId };
      };
      const setup = serial(sKey, async () => {
        if (state.busy) {
          throw new AppError("gate.denied", "当前会话正在执行中，可直接发送实时纠偏或新开会话", {
            busy: true,
          });
        }
        deps.bindingForTier("primary");
        const conv = state.conversation;
        activeByTarget.set(keyOf(target), conv.id);
        const earlyStop = cancelIfStopped(conv.id);
        if (earlyStop) return earlyStop;
        const { system, freshlyFrozen } = await buildStableSystemPrompt(prefixDeps, conv);
        const workspaceDelta = await computeWorkspaceDelta(prefixDeps, conv, { freshlyFrozen });
        const midStop = cancelIfStopped(conv.id);
        if (midStop) return midStop;
        stampConversationTurnMeta(conv, send, text, workspaceDelta, nextId, deps.clock);
        await deps.store.save(conv);
        const lateStop = cancelIfStopped(conv.id);
        if (lateStop) return lateStop;
        const controller = new AbortController();
        state.controller = controller;
        setBusy(state, true);
        state.pending = runSessionTurn(runnerHost, state, send, system, controller.signal);
        return { conversationId: conv.id };
      });
      pendingSetups.set(sKey, setup);
      try {
        return await setup;
      } finally {
        if (pendingSetups.get(sKey) === setup) pendingSetups.delete(sKey);
      }
    },

    async steer(
      target: Target,
      text: string,
      conversationId?: string,
    ): Promise<{ queued: boolean }> {
      const clean = text.trim();
      if (!clean) throw new AppError("input.invalid", "纠偏指令不能为空", { field: "text" });
      const id = conversationId || activeByTarget.get(keyOf(target));
      const state = id ? states.get(slotKeyOf(target, id)) : undefined;
      if (!state || !state.busy) return { queued: false };
      state.steeringQueue.push(clean);
      return { queued: true };
    },

    async fork(
      target: Target,
      fromMessageId: string,
      label?: string,
      conversationId?: string,
    ): Promise<SessionView> {
      const state = await resolveSlot(target, conversationId);
      return serial(slotKeyOf(target, state.conversation.id), async () => {
        assertSlotIdle(state, "分叉对话");
        forkAtMessage(state.conversation, fromMessageId, label, deps.clock.now());
        state.conversation.updated = deps.clock.iso();
        await deps.store.save(state.conversation);
        return buildSessionViewFromSlot(state);
      });
    },

    async stop(target: Target, conversationId?: string): Promise<void> {
      const targetKeys = collectStopKeys(
        target,
        conversationId,
        states,
        pendingSetups,
        keyOf,
        slotKeyOf,
      );
      for (const sKey of targetKeys) {
        if (pendingSetups.has(sKey)) pendingStops.add(sKey);
        states.get(sKey)?.controller?.abort();
      }
      await Promise.allSettled(
        targetKeys.flatMap((k) => [pendingSetups.get(k), states.get(k)?.pending]),
      );
    },

    list: listWithRuntime,

    async newConversation(target: Target, options?: SessionNewOptions): Promise<ConversationItem> {
      const conv = await deps.store.create(target, options);
      createSlot(target, conv);
      activeByTarget.set(keyOf(target), conv.id);
      return buildConversationItem(conv);
    },

    manage: (target: Target, action: ConversationManageAction) =>
      serial(slotKeyOf(target, action.conversationId), () =>
        executeManageAction(opsHost, target, action),
      ),

    async handoff(
      target: Target,
      options: SessionHandoffOptions = {},
    ): Promise<SessionHandoffResult> {
      const source = await resolveSlot(target, options.conversationId);
      return serial(slotKeyOf(target, source.conversation.id), () =>
        executeHandoff(opsHost, target, source, options),
      );
    },

    async usage(target: Target, conversationId?: string): Promise<ContextUsageView> {
      const state = await resolveSlot(target, conversationId);
      const binding = deps.bindingForTier("primary");
      const msgs = activeMessages(state.conversation);
      const system = await previewSystemPrompt(prefixDeps, state.conversation);
      const tokens = contextTokens(system, msgs, leadToolSpecs(target), binding.model);
      return buildUsageView(
        state.conversation,
        tokens,
        binding.contextWindow,
        compactThreshold(binding.contextWindow),
        msgs.length,
      );
    },

    async compact(
      target: Target,
      instructions?: string,
      conversationId?: string,
    ): Promise<CompactResult> {
      const state = await resolveSlot(target, conversationId);
      return serial(slotKeyOf(target, state.conversation.id), async () => {
        assertSlotIdle(state, "压缩");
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

    running: () => collectRunningRows(states),

    async idle(target: Target, conversationId?: string): Promise<void> {
      if (conversationId) {
        await states.get(slotKeyOf(target, conversationId))?.pending;
        return;
      }
      const tKey = keyOf(target);
      await Promise.allSettled(
        [...states.values()].filter((s) => keyOf(s.target) === tKey).map((s) => s.pending),
      );
    },

    dispose: () => disposeAllSlots(states, activeByTarget, pendingSetups, pendingStops),
  };
}

export type SessionManager = ReturnType<typeof createSessionManager>;
