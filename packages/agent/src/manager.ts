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
import { loadTaskSkill, resolveTaskSlot } from "./task-skill.js";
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
import { conversationDraft, publishCheckpoint } from "./checkpoint.js";
import { createOperations, type SessionOperation } from "./operations.js";
import type { ConversationFile } from "./types.js";
import { compactConversation } from "./compact.js";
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
  const operations = createOperations();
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

  const { createSlot, resolveSlot, evictIdleSlots } = createSlotRegistry<TTarget>(
    deps,
    states,
    activeByTarget,
    keyOf,
    slotKeyOf,
    operations.reserved,
  );

  function withOperation<T>(
    target: TTarget,
    id: string | undefined,
    run: (state: TargetState<TTarget>, op: SessionOperation) => Promise<T>,
  ): Promise<T> {
    const key = keyOf(target);
    return operations.track(
      key,
      id || activeByTarget.get(key),
      async (op) => {
        const state = await resolveSlot(target, id);
        op.bind(state.conversation.id);
        return run(state, op);
      },
      evictIdleSlots,
    );
  }

  function maintain<T>(
    target: TTarget,
    id: string | undefined,
    action: "交接" | "压缩",
    run: (state: TargetState<TTarget>, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return withOperation(target, id, async (state, { signal }) => {
      assertSlotIdle(state, action);
      const execute = () =>
        serial(slotKeyOf(target, state.conversation.id), async () => {
          signal.throwIfAborted();
          assertSlotIdle(state, action);
          state.closing = true;
          setBusy(state, true);
          try {
            return await run(state, signal);
          } finally {
            state.closing = false;
            setBusy(state, false);
          }
        });
      return action === "交接" ? serial(`target:${keyOf(target)}`, execute) : execute();
    });
  }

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
    store: { save: (conv: ConversationFile) => publishCheckpoint(deps.store, state, conv) },
    decisions: () => state.conversation.proposalDecisions,
    limiter: deps.limiter,
    port: deps.port,
    binding: (path: string) => deps.bindingForTier("fast", path),
    context: deps.context,
    modeSpec: deps.modeSpec,
    skillRoots: deps.skillRoots,
    nextId,
    emit: (event: SessionEvent) => emit(state, event),
  });

  // 轮次不独占整个会话锁。与作者的提案操作按同一槽串行提交，不用旧快照覆盖并发决定。
  const saveTurn = (
    state: TargetState<TTarget>,
    draft: ConversationFile,
    signal?: AbortSignal,
    compacting = false,
  ) =>
    serial(slotKeyOf(state.target, draft.id), () => {
      signal?.throwIfAborted();
      // 合成后、保活技能异步加载期间若有新裁决，不发布与当前裁决冲突的摘要。
      if (compacting && draft.proposalDecisions !== state.conversation.proposalDecisions)
        throw new AppError("storage.conflict", "提案状态已更新，未替换原历史，请重试压缩");
      draft.proposalDecisions = state.conversation.proposalDecisions;
      return publishCheckpoint(deps.store, state, draft);
    });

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
    saveTurn,
    runCompact(state, draft, system, options) {
      draft.proposalDecisions = state.conversation.proposalDecisions;
      return compactConversation(
        {
          ...compactCtxFor(state),
          store: {
            save: (conv) => saveTurn(state, conv, options?.signal, true),
            saveUsage: (conv) => saveTurn(state, conv, options?.signal, false),
          },
        },
        draft,
        slotKeyOf(state.target, draft.id),
        system,
        options,
      );
    },
  };

  return {
    async view(
      target: TTarget,
      options: { conversationId?: string; leafId?: string; branchId?: string; limit?: number } = {},
    ): Promise<SessionView> {
      const state = await resolveSlot(target, options.conversationId);
      const runView = () =>
        serial(slotKeyOf(target, state.conversation.id), async () => {
          const view = await applyViewSelection(deps, state, target, options);
          activeByTarget.set(keyOf(target), state.conversation.id);
          return view;
        });
      return options.conversationId ? serial(`target:${keyOf(target)}`, runView) : runView();
    },

    async send(target: TTarget, send: SessionSend): Promise<{ conversationId: string }> {
      const text = send.text.trim();
      if (!text) throw new AppError("input.invalid", "消息不能为空", { field: "text" });
      return withOperation(target, send.conversationId, async (state, op) => {
        const sKey = slotKeyOf(target, state.conversation.id);
        if (state.busy && state.closing) assertSlotIdle(state, "发送");
        const cancelIfStopped = (convId: string) => {
          if (!op.signal.aborted) return null;
          emit(state, { type: "end", reason: "cancelled" });
          return { conversationId: convId };
        };
        const result = await serial(sKey, async () => {
          if (state.busy) {
            throw new AppError("gate.denied", "当前会话正在执行中，可直接发送实时纠偏或新开会话", {
              busy: true,
            });
          }
          const earlyStop = cancelIfStopped(state.conversation.id);
          if (earlyStop) return earlyStop;
          deps.bindingForTier("primary", target.path);
          const conv = conversationDraft(state.conversation);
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
          const roots = deps.skillRoots(conv.target.mode);
          const resolved = send.skillCommand?.trim()
            ? await resolveTaskSlot(modeSpec, send.skillCommand, roots)
            : undefined;
          const prevPhase = resolveBranchCognitivePhase(conv);
          const phaseResolution = resolveTurnPhase({
            spec: modeSpec.phases,
            requestedPhase: send.cognitivePhase,
            skillCommand: send.skillCommand,
            skillDeclaredPhase: resolved?.slot?.phase,
            currentPhase: prevPhase,
          });
          const slot = resolved?.slot;
          if (
            slot &&
            resolved &&
            !isSkillBlockedInPhase(
              phaseResolution.policy,
              slot.id,
              slot.command,
              slot.phase,
              modeSpec.phases,
            )
          ) {
            const stylePack = await modeSpec.resolveStylePack?.(conv.target).catch(() => undefined);
            const loaded = await loadTaskSkill(modeSpec, resolved, roots, phaseResolution.policy, {
              stylePack,
            }).catch(() => undefined);
            if (loaded)
              injectedSkill = {
                id: loaded.id,
                command: loaded.command,
                name: loaded.name,
                content: renderAdaptedSkillBody(modeSpec.compatToolMap, loaded),
              };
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
          conv.privateHistoryPhase = phaseResolution.policy?.privateHistory
            ? phaseResolution.policy.id
            : undefined;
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
          const beforeSave = cancelIfStopped(conv.id);
          if (beforeSave) return beforeSave;
          await publishCheckpoint(deps.store, state, conv, true);
          activeByTarget.set(keyOf(target), conv.id);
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
          state.task = undefined;
          setBusy(state, true);
          return {
            conversationId: conv.id,
            system,
            route: injectedSkill ? resolved?.task : undefined,
          };
        });
        // 退出 setup 的 AsyncLocalStorage 锁上下文后再启动后台轮次，避免保存时重入。
        if ("system" in result && typeof result.system === "string") {
          op.follow(
            runSessionTurn(runnerHost, state, send, result.system, op.signal, result.route),
          );
        }
        return { conversationId: result.conversationId };
      });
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
        const draft = conversationDraft(state.conversation);
        forkAtMessage(draft, fromMessageId, label, deps.clock.now());
        draft.updated = deps.clock.iso();
        await publishCheckpoint(deps.store, state, draft);
        return buildSessionViewFromSlot(state, 80, deps.modeSpec(target.mode));
      });
    },

    async stop(target: TTarget, conversationId?: string): Promise<void> {
      return operations.wait(true, keyOf(target), conversationId);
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
            serial(slotKeyOf(target, action.conversationId), () => {
              if (operations.reserved(keyOf(target), action.conversationId)) {
                throw new AppError("gate.denied", "当前会话正在运行，请先停止再删除", {
                  busy: true,
                });
              }
              return executeManageAction(opsHost, target, action);
            }),
          )
        : serial(slotKeyOf(target, action.conversationId), () =>
            executeManageAction(opsHost, target, action),
          ),

    async handoff(
      target: TTarget,
      options: SessionHandoffOptions = {},
    ): Promise<SessionHandoffResult> {
      return maintain(target, options.conversationId, "交接", (state, signal) =>
        executeHandoff(opsHost, target, state, options, signal),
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
      return maintain(target, conversationId, "压缩", async (state, signal) => {
        const binding = deps.bindingForTier("primary", target.path);
        const draft = conversationDraft(state.conversation);
        const { system } = await buildStableSystemPrompt(prefixDeps, draft);
        return compactConversation(
          compactCtxFor(state),
          draft,
          slotKeyOf(target, draft.id),
          system,
          {
            ...(instructions ? { instructions } : {}),
            signal,
            force: true,
            tools: leadToolSpecs(target),
            model: binding.model,
            contextWindow: binding.contextWindow,
          },
        );
      });
    },

    running: () => collectRunningRows(states),
    idle: (target, conversationId) => operations.wait(false, keyOf(target), conversationId),
    dispose: () =>
      operations.dispose(() => {
        states.clear();
        activeByTarget.clear();
      }),
  };
}
