/**
 * 统一 PI Agent 多会话隔离管理器：
 *  - 按 (target, conversationId) 独立维护运行时槽，同书多会话互不串台、互不阻塞；
 *  - 全链路支持显式 conversationId（缺省平滑回落 activeByTarget / SQLite current_id）；
 *  - 支持结构化纪元压缩（compact）、会话治理（manage）与跨会话交接（handoff）。
 */
import { randomBytes } from "node:crypto";
import type { ModeTarget } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import { normalizePathKey } from "@zhizhang/core/fs";
import { createSerialRunner } from "@zhizhang/core/lock";
import { loadSkill } from "@zhizhang/core/skills";
import type {
  CompactResult,
  ContextUsageView,
  ConversationItem,
  ConversationManageAction,
  RunningRow,
  SessionEvent,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionNewOptions,
  SessionSend,
  SessionView,
} from "./contracts.js";
import { compactConversation, type CompactOptions } from "./compact.js";
import { activeMessages, forkAtMessage, resolveBranchCognitivePhase } from "./history.js";
import {
  buildPhaseDirectiveBlock,
  findPhasePolicy,
  isSkillBlockedInPhase,
  resolveTurnPhase,
} from "./phase.js";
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
  type ManagerOpsHost,
} from "./manager-ops.js";
import { createSlotRegistry } from "./manager-slots.js";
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
import { createUniversalTools, renderAdaptedSkillBody } from "./universal-tools.js";

export { toChatMessages } from "./projection.js";
export type { AgentBinding, SessionDeps } from "./turn-runner.js";

const keyOf = (target: ModeTarget) => `${target.mode}:${normalizePathKey(target.path)}`;
const slotKeyOf = (target: ModeTarget, conversationId: string) =>
  `${keyOf(target)}#${conversationId}`;

export interface SessionManager<TTarget extends ModeTarget = ModeTarget> {
  view(
    target: TTarget,
    options?: { conversationId?: string; leafId?: string; branchId?: string; limit?: number },
  ): Promise<SessionView>;
  send(target: TTarget, send: SessionSend): Promise<{ conversationId: string }>;
  steer(target: TTarget, text: string, conversationId?: string): Promise<{ queued: boolean }>;
  fork(
    target: TTarget,
    fromMessageId: string,
    label?: string,
    conversationId?: string,
  ): Promise<SessionView>;
  stop(target: TTarget, conversationId?: string): Promise<void>;
  list(target: TTarget): Promise<ConversationItem[]>;
  newConversation(target: TTarget, options?: SessionNewOptions): Promise<ConversationItem>;
  manage(target: TTarget, action: ConversationManageAction): Promise<ConversationItem[]>;
  handoff(target: TTarget, options?: SessionHandoffOptions): Promise<SessionHandoffResult>;
  usage(target: TTarget, conversationId?: string): Promise<ContextUsageView>;
  compact(target: TTarget, instructions?: string, conversationId?: string): Promise<CompactResult>;
  running(): RunningRow<TTarget>[];
  idle(target: TTarget, conversationId?: string): Promise<void>;
  dispose(): Promise<void>;
}

export function createSessionManager<TTarget extends ModeTarget = ModeTarget>(
  deps: SessionDeps<TTarget>,
): SessionManager<TTarget> {
  const states = new Map<string, TargetState<TTarget>>();
  const activeByTarget = new Map<string, string>();
  const pendingStops = new Set<string>();
  const pendingSetups = new Map<string, Promise<unknown>>();
  const serial = createSerialRunner();
  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}${deps.clock.now().toString(36)}${idCounter.toString(36)}${randomBytes(2).toString("hex")}`;
  };

  const subagents = createSubagentRunner<TTarget>({
    clock: deps.clock,
    limiter: deps.limiter,
    port: deps.port,
    bindingForTier: deps.bindingForTier,
    modeSpec: deps.modeSpec,
    skillRoots: deps.skillRoots,
    baseToolCtx: deps.toolCtx,
    nextId,
    keyOf,
    ...(deps.fanOutStaggerMs !== undefined ? { staggerMs: deps.fanOutStaggerMs } : {}),
  });

  const { createSlot, resolveSlot } = createSlotRegistry<TTarget>(
    deps,
    states,
    activeByTarget,
    keyOf,
    slotKeyOf,
  );

  function emit(state: TargetState<TTarget>, event: SessionEvent): void {
    deps.emit({
      kind: "session",
      target: state.target,
      conversationId: state.conversation.id,
      event,
    });
  }

  function setBusy(state: TargetState<TTarget>, busy: boolean): void {
    if (busy) states.set(slotKeyOf(state.target, state.conversation.id), state);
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

  const leadToolSpecs = (target: TTarget) => {
    const spec = deps.modeSpec(target.mode);
    return toolSpecs([...spec.tools("lead", target), ...createUniversalTools(spec)]);
  };

  const compactCtxFor = (state: TargetState<TTarget>) => ({
    clock: deps.clock,
    store: deps.store,
    limiter: deps.limiter,
    port: deps.port,
    binding: (path: string) => deps.bindingForTier("fast", path),
    context: deps.context,
    modeSpec: deps.modeSpec,
    skillRoots: deps.skillRoots,
    nextId,
    emit: (event: SessionEvent) => emit(state, event),
  });

  const runCompact = (state: TargetState<TTarget>, system: string, options?: CompactOptions) =>
    compactConversation(
      compactCtxFor(state),
      state.conversation,
      slotKeyOf(state.target, state.conversation.id),
      system,
      options,
    );

  const listWithRuntime = (target: TTarget) =>
    listSlotsWithRuntime(deps, states, activeByTarget, keyOf, target);

  const opsHost: ManagerOpsHost<TTarget> = {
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
  const runnerHost: TurnRunnerHost<TTarget> = {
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
      target: TTarget,
      options: { conversationId?: string; leafId?: string; branchId?: string; limit?: number } = {},
    ): Promise<SessionView> {
      const state = await resolveSlot(target, options.conversationId);
      const runView = () =>
        serial(slotKeyOf(target, state.conversation.id), async () => {
          activeByTarget.set(keyOf(target), state.conversation.id);
          return applyViewSelection(deps, state, target, options);
        });
      return options.conversationId ? serial(`target:${keyOf(target)}`, runView) : runView();
    },

    async send(target: TTarget, send: SessionSend): Promise<{ conversationId: string }> {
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
        deps.bindingForTier("primary", target.path);
        const conv = state.conversation;
        activeByTarget.set(keyOf(target), conv.id);
        const earlyStop = cancelIfStopped(conv.id);
        if (earlyStop) return earlyStop;
        const { system, freshlyFrozen } = await buildStableSystemPrompt(prefixDeps, conv);
        const { delta: workspaceDelta, snapshot: deltaSnapshot } = await computeWorkspaceDelta(
          prefixDeps,
          conv,
          { freshlyFrozen },
        );
        const midStop = cancelIfStopped(conv.id);
        if (midStop) return midStop;
        const modeSpec = deps.modeSpec(conv.target.mode);
        let injectedSkill:
          | { id: string; command: string; name: string; content: string; phase?: string }
          | undefined;
        if (send.skillCommand?.trim()) {
          const stylePack = await modeSpec.resolveStylePack?.(conv.target).catch(() => undefined);
          const loaded = await loadSkill(
            conv.target.mode,
            send.skillCommand,
            deps.skillRoots(conv.target.mode),
            { ...(stylePack ? { stylePack } : {}) },
          ).catch(() => undefined);
          if (loaded) {
            injectedSkill = {
              id: loaded.id,
              command: loaded.command,
              name: loaded.name,
              content: renderAdaptedSkillBody(modeSpec.compatToolMap, loaded),
              ...(loaded.phase ? { phase: loaded.phase } : {}),
            };
          }
        }
        const prevPhase = resolveBranchCognitivePhase(conv);
        const phaseResolution = resolveTurnPhase({
          spec: modeSpec.phases,
          requestedPhase: send.cognitivePhase,
          skillCommand: send.skillCommand,
          skillDeclaredPhase: injectedSkill?.phase,
          currentPhase: prevPhase,
        });
        if (
          injectedSkill &&
          send.cognitivePhase &&
          isSkillBlockedInPhase(phaseResolution.policy, injectedSkill.id, injectedSkill.command)
        ) {
          injectedSkill = undefined;
        }
        const activeList = activeMessages(conv);
        const needsFullPhaseBlock =
          phaseResolution.changed ||
          activeList.length === 0 ||
          activeList[activeList.length - 1]?.role === "summary";
        const prevPolicy = findPhasePolicy(modeSpec.phases, phaseResolution.previousPhase);
        const phaseDirective = phaseResolution.policy
          ? buildPhaseDirectiveBlock(phaseResolution.policy, {
              ...(phaseResolution.changed && prevPolicy
                ? { previousPhaseLabel: prevPolicy.label }
                : {}),
              ...(phaseResolution.reason ? { reason: phaseResolution.reason } : {}),
              compact: !needsFullPhaseBlock,
            })
          : undefined;
        const resetRevisionRounds = Boolean(
          phaseResolution.changed && !phaseResolution.policy?.maxRevisionRounds,
        );
        if (phaseResolution.changed) conv.loadedSkills = [];
        stampConversationTurnMeta(
          conv,
          send,
          text,
          workspaceDelta,
          nextId,
          deps.clock,
          modeSpec.inferConversationKind,
          injectedSkill,
          {
            deltaSnapshot,
            ...(phaseResolution.policy ? { cognitivePhase: phaseResolution.policy.id } : {}),
            ...(phaseDirective ? { phaseDirective } : {}),
            resetRevisionRounds,
          },
        );
        await deps.store.save(conv);
        const lateStop = cancelIfStopped(conv.id);
        if (lateStop) return lateStop;
        if (phaseResolution.changed && phaseResolution.policy) {
          emit(state, {
            type: "phase_changed",
            phase: phaseResolution.policy.id,
            label: phaseResolution.policy.label,
            ...(phaseResolution.previousPhase
              ? { previousPhase: phaseResolution.previousPhase }
              : {}),
            reason: phaseResolution.reason ?? "default",
          });
        }
        if (injectedSkill) {
          emit(state, {
            type: "skill_loaded",
            skillId: injectedSkill.id,
            title: injectedSkill.name,
          });
        }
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
      target: TTarget,
      text: string,
      conversationId?: string,
    ): Promise<{ queued: boolean }> {
      const clean = text.trim();
      if (!clean) throw new AppError("input.invalid", "纠偏指令不能为空", { field: "text" });
      const id = conversationId || activeByTarget.get(keyOf(target));
      const state = id ? states.get(slotKeyOf(target, id)) : undefined;
      if (!state || !state.busy || state.closing) return { queued: false };
      state.steeringQueue.push(clean);
      return { queued: true };
    },

    async fork(
      target: TTarget,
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
        return buildSessionViewFromSlot(state, 80, deps.modeSpec(target.mode));
      });
    },

    async stop(target: TTarget, conversationId?: string): Promise<void> {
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

    newConversation: (target: TTarget, options?: SessionNewOptions): Promise<ConversationItem> =>
      serial(`target:${keyOf(target)}`, async () => {
        const conv = await deps.store.create(target, options);
        createSlot(target, conv);
        activeByTarget.set(keyOf(target), conv.id);
        return buildConversationItem(conv);
      }),

    manage: (target: TTarget, action: ConversationManageAction) =>
      action.action === "delete"
        ? serial(`target:${keyOf(target)}`, () =>
            serial(slotKeyOf(target, action.conversationId), () =>
              executeManageAction(opsHost, target, action),
            ),
          )
        : serial(slotKeyOf(target, action.conversationId), () =>
            executeManageAction(opsHost, target, action),
          ),

    async handoff(
      target: TTarget,
      options: SessionHandoffOptions = {},
    ): Promise<SessionHandoffResult> {
      const source = await resolveSlot(target, options.conversationId);
      return serial(`target:${keyOf(target)}`, () =>
        serial(slotKeyOf(target, source.conversation.id), () =>
          executeHandoff(opsHost, target, source, options),
        ),
      );
    },

    async usage(target: TTarget, conversationId?: string): Promise<ContextUsageView> {
      const state = await resolveSlot(target, conversationId);
      const binding = deps.bindingForTier("primary", target.path);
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
      target: TTarget,
      instructions?: string,
      conversationId?: string,
    ): Promise<CompactResult> {
      const state = await resolveSlot(target, conversationId);
      return serial(slotKeyOf(target, state.conversation.id), async () => {
        assertSlotIdle(state, "压缩");
        const binding = deps.bindingForTier("primary", target.path);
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

    async idle(target: TTarget, conversationId?: string): Promise<void> {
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
