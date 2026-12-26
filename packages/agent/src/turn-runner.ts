/**
 * Lead Agent 单轮执行器（KV-Cache 优先内核）：
 *  - MAX_TOOL_ROUNDS = 24（含重复工具调用早期熔断），收尾轮严禁清空 tools；
 *  - 支持 mid-stream steeringQueue 实时纠偏并统一推送遥测/子代理/暂存事件。
 */
import {
  addAgentUsage,
  computeCacheTelemetry,
  type AgentTaskRoute,
  type AgentUsage,
  type ModeAgentSpec,
  type ModeTarget,
  type StagedArtifactNotice,
} from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { classify, isAppError } from "@zhizhang/core/errors";
import { estimateTokensRaw, type ConcurrencyLimiter, type ModelPrice } from "@zhizhang/core/model";
import { isRecord } from "@zhizhang/core/schema";
import type { SkillRoots } from "@zhizhang/core/skills";
import type { ModelTier, ToolCtx, ToolDefinition } from "@zhizhang/core/tool";
import type {
  AgentEvent,
  CollaborationMode,
  CompactResult,
  ContextSettings,
  SessionEvent,
  SessionSend,
  SubagentTraceView,
  TaskState,
  ThinkingLevel,
} from "./contracts.js";
import { conversationDraft, runIsolatedAutoCompact } from "./checkpoint.js";
import type { CompactOptions } from "./compact.js";
import {
  activeMessages,
  appendMessage,
  resolveBranchCognitivePhase,
  resolveBranchRevisionRounds,
  setBranchCognitivePhase,
  setBranchRevisionRounds,
  visibleMessages,
  type ConversationStore,
} from "./history.js";
import { runAgentLoop } from "./loop.js";
import { bumpRevisionRound, findPhasePolicy } from "./phase.js";
import { contextTokens, toChatMessages } from "./projection.js";
import { resolveTurnCost, runAssistantRound, totalUsageTokens } from "./round.js";
import type { SubagentRunner } from "./subagent-runner.js";
import { clipToolOutput, toAssistantRecord, toolSpecs } from "./tools.js";
import type { AssistantPort, AssistantTurnAnswer, ConversationFile } from "./types.js";
import { createUniversalTools } from "./universal-tools.js";

const MAX_TOOL_ROUNDS = 24;

export interface AgentBinding {
  connection: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
  cacheRetention?: "none" | "short" | "long";
  thinking?: ThinkingLevel;
  temperature?: number;
  price?: ModelPrice;
}

export interface SessionDeps<TTarget extends ModeTarget = ModeTarget> {
  clock: Clock;
  store: ConversationStore<TTarget>;
  limiter(): ConcurrencyLimiter;
  port(): AssistantPort;
  bindingForTier(tier: ModelTier, targetPath: string): AgentBinding;
  modeSpec(mode: string): ModeAgentSpec;
  skillRoots(mode: string): SkillRoots;
  toolCtx(target: TTarget): ToolCtx;
  context(): ContextSettings;
  preferences(): string;
  readonly(): boolean;
  collaborationMode(): CollaborationMode;
  emit(event: AgentEvent<TTarget>): void;
  onBusyChange?(): void;
  fanOutStaggerMs?: number;
}

export interface TargetState<TTarget extends ModeTarget = ModeTarget> {
  target: TTarget;
  conversation: ConversationFile;
  busy: boolean;
  stream: string;
  thinkingStream: string;
  since: string;
  task?: TaskState;
  activeSubagents: Map<string, SubagentTraceView>;
  steeringQueue: string[];
  closing?: boolean;
}

export interface TurnRunnerHost<TTarget extends ModeTarget = ModeTarget> {
  deps: SessionDeps<TTarget>;
  subagents: SubagentRunner<TTarget>;
  keyOf(target: TTarget): string;
  nextId(prefix: string): string;
  emit(state: TargetState<TTarget>, event: SessionEvent): void;
  setBusy(state: TargetState<TTarget>, busy: boolean): void;
  compactThreshold(window: number): number;
  saveTurn(
    state: TargetState<TTarget>,
    draft: ConversationFile,
    signal?: AbortSignal,
  ): Promise<void>;
  runCompact(
    state: TargetState<TTarget>,
    draft: ConversationFile,
    system: string,
    options?: CompactOptions,
  ): Promise<CompactResult>;
}

const toArtifactView = (n: StagedArtifactNotice) => ({
  kind: n.kind,
  id: n.id,
  title: n.title,
  ...(n.chapterId ? { chapterId: n.chapterId } : {}),
  ...(n.kind === "candidate" ? { candidateId: n.id } : {}),
  ...(n.summary ? { summary: n.summary } : {}),
});

async function invokeRound<TTarget extends ModeTarget>(
  host: TurnRunnerHost<TTarget>,
  state: TargetState<TTarget>,
  conv: ConversationFile,
  binding: AgentBinding,
  system: string,
  specs: ReturnType<typeof toolSpecs>,
  signal: AbortSignal,
): Promise<AssistantTurnAnswer> {
  const { deps } = host;
  const scope = `${host.keyOf(state.target)}#${state.conversation.id}`;
  const callOnce = () =>
    runAssistantRound({
      clock: deps.clock,
      limiter: deps.limiter(),
      port: deps.port(),
      scope,
      signal,
      contextWindow: binding.contextWindow,
      request: {
        connection: binding.connection,
        model: binding.model,
        system,
        messages: visibleMessages(conv),
        tools: specs,
        maxOutput: binding.maxTokens,
        ...(binding.thinking ? { thinking: binding.thinking } : {}),
        ...(binding.temperature !== undefined ? { temperature: binding.temperature } : {}),
        sessionId: state.conversation.id,
        cacheRetention: binding.cacheRetention ?? "long",
      },
      onStart() {
        state.stream = "";
        state.thinkingStream = "";
      },
      onDelta(ev) {
        if (ev.type === "text_delta") {
          state.stream += ev.delta;
          host.emit(state, { type: "text_delta", delta: ev.delta });
        } else if (ev.type === "thinking_delta") {
          state.thinkingStream += ev.delta;
          host.emit(state, { type: "thinking_delta", delta: ev.delta });
        }
      },
      onReset() {
        state.stream = "";
        state.thinkingStream = "";
        host.emit(state, { type: "stream_reset" });
      },
    });
  try {
    return await callOnce();
  } catch (err) {
    if (
      isAppError(err, "model.context_overflow") &&
      deps.context().enabled &&
      visibleMessages(conv).length > 2
    ) {
      const res = await runIsolatedAutoCompact(
        host.runCompact,
        state,
        conv,
        system,
        {
          contextWindow: binding.contextWindow,
          signal,
          force: true,
          tools: specs,
          model: binding.model,
        },
        true,
      );
      if (res && res.tokensAfter < res.tokensBefore) return await callOnce();
    }
    throw err;
  }
}

export async function runSessionTurn<TTarget extends ModeTarget>(
  host: TurnRunnerHost<TTarget>,
  state: TargetState<TTarget>,
  send: SessionSend,
  system: string,
  signal: AbortSignal,
  route?: AgentTaskRoute,
): Promise<void> {
  try {
    signal.throwIfAborted();
    await executeTurn(host, state, send, system, signal, route);
  } catch (err) {
    state.closing = true;
    if (state.task) state.task.endedAt = host.deps.clock.now();
    const appErr = classify(err);
    host.emit(
      state,
      signal.aborted || appErr.code === "run.stopped"
        ? { type: "end", reason: "cancelled" }
        : { type: "end", reason: "failed", error: { code: appErr.code, message: appErr.message } },
    );
  } finally {
    state.activeSubagents.clear();
    state.closing = false;
    state.stream = "";
    state.thinkingStream = "";
    state.steeringQueue.length = 0;
    host.setBusy(state, false);
  }
}

async function executeTurn<TTarget extends ModeTarget>(
  host: TurnRunnerHost<TTarget>,
  state: TargetState<TTarget>,
  send: SessionSend,
  system: string,
  signal: AbortSignal,
  route?: AgentTaskRoute,
): Promise<void> {
  const { deps } = host;
  const conv = conversationDraft(state.conversation);
  const modeSpec = deps.modeSpec(state.target.mode);
  const stagingTools = new Set(modeSpec.stagingToolNames ?? []);
  const resolvedStylePack = await modeSpec.resolveStylePack?.(state.target).catch(() => undefined);
  signal.throwIfAborted();
  const initialPhase = resolveBranchCognitivePhase(conv);
  const task: TaskState = {
    id: host.nextId("t"),
    name: send.skillCommand ?? "agent",
    completed: [],
    current: "",
    waiting: "",
    tokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    startedAt: deps.clock.now(),
    ...(initialPhase ? { cognitivePhase: initialPhase } : {}),
  };
  state.task = task;

  const tools: ToolDefinition[] = [
    ...modeSpec.tools("lead", state.target),
    ...createUniversalTools(modeSpec, {
      target: state.target,
      ...(route ? { route } : {}),
      onSkillLoaded(skillId, title) {
        const list = conv.loadedSkills ?? [];
        conv.loadedSkills = [...list.filter((id) => id !== skillId), skillId];
        host.emit(state, { type: "skill_loaded", skillId, title });
      },
      getActivePhase: () => resolveBranchCognitivePhase(conv),
      onPhaseChanged(next) {
        const nextPolicy = findPhasePolicy(modeSpec.phases, next.phase);
        conv.loadedSkills = [];
        setBranchCognitivePhase(conv, next.phase);
        conv.privateHistoryPhase = nextPolicy?.privateHistory ? next.phase : undefined;
        if (!nextPolicy?.maxRevisionRounds) {
          setBranchRevisionRounds(conv, undefined);
          delete task.revisionRound;
        }
        task.cognitivePhase = next.phase;
        host.emit(state, {
          type: "phase_changed",
          phase: next.phase,
          label: next.label,
          ...(next.previousPhase ? { previousPhase: next.previousPhase } : {}),
          reason: next.reason,
        });
      },
    }),
  ];
  const routedTools = route
    ? tools.filter((tool) => route.allowedTools.includes(tool.name))
    : tools;
  const specs = toolSpecs(routedTools);
  const baseCtx = deps.toolCtx(state.target);
  const baseHost = baseCtx.host;
  const emitArtifact = (artifact: StagedArtifactNotice) =>
    host.emit(state, { type: "artifact_staged", artifact: toArtifactView(artifact) });

  const accumulateUsage = (usage: AgentUsage) => {
    task.tokens += totalUsageTokens(usage);
    task.cachedTokens += usage.cachedInput;
    task.cacheWriteTokens += usage.cacheWrite ?? 0;
    const cost = usage.cost ?? null;
    task.cost = task.cost === null || cost === null ? null : task.cost + cost;
    conv.usage = addAgentUsage(conv.usage, usage);
    host.emit(state, { type: "cache_stats", telemetry: computeCacheTelemetry(conv.usage) });
  };

  const recordAnswerUsage = (answer: AssistantTurnAnswer, binding: AgentBinding) => {
    const turnCost = resolveTurnCost(answer, binding.price);
    accumulateUsage({ ...answer.usage, cost: turnCost });
  };

  const ctx: ToolCtx = {
    ...baseCtx,
    sessionId: conv.id,
    ...(resolvedStylePack ? { stylePack: resolvedStylePack } : {}),
    signal,
    host: baseHost
      ? {
          ...baseHost,
          stageArtifact(artifact) {
            emitArtifact(artifact);
            baseHost.stageArtifact(artifact);
          },
          async spawnSubagent(req) {
            const res = await host.subagents.run(
              {
                target: state.target,
                conversationId: conv.id,
                frozenAnchor: conv.frozenAnchor,
                signal,
                emit: (event) => host.emit(state, event),
                onTraceUpdate(trace) {
                  if (trace.status === "running") state.activeSubagents.set(trace.id, trace);
                  else state.activeSubagents.delete(trace.id);
                  deps.onBusyChange?.();
                },
                onArtifactStaged: emitArtifact,
              },
              req,
            );
            accumulateUsage(res.usage);
            return res;
          },
        }
      : undefined,
  };

  let lastKnownTokens = 0;
  let deltaTokensSinceReport = 0;
  let compactCooldown = false;

  const drainSteering = (modelName?: string): boolean => {
    if (state.steeringQueue.length === 0) return false;
    const steeredText = state.steeringQueue.splice(0).join("\n");
    const fullText = `【作者实时纠偏】${steeredText}`;
    appendMessage(conv, {
      role: "user",
      id: host.nextId("u"),
      text: fullText,
      at: deps.clock.now(),
    });
    deltaTokensSinceReport += estimateTokensRaw(fullText, modelName);
    host.emit(state, { type: "steered", text: steeredText });
    return true;
  };

  const binding = deps.bindingForTier("primary", state.target.path);
  const staticTokens =
    estimateTokensRaw(system, binding.model) +
    (specs.length ? estimateTokensRaw(JSON.stringify(specs), binding.model) : 0);
  const maybeCompact = async () => {
    if (!deps.context().enabled || compactCooldown) return;
    if (findPhasePolicy(modeSpec.phases, resolveBranchCognitivePhase(conv))?.privateHistory) return;
    const estimated =
      lastKnownTokens > 0
        ? lastKnownTokens + deltaTokensSinceReport
        : staticTokens + contextTokens("", visibleMessages(conv), undefined, binding.model);
    const threshold = host.compactThreshold(binding.contextWindow);
    if (estimated > threshold) {
      const result = await runIsolatedAutoCompact(
        host.runCompact,
        state,
        conv,
        system,
        {
          contextWindow: binding.contextWindow,
          signal,
          tools: specs,
          model: binding.model,
        },
        false,
      );
      const afterEstimated =
        staticTokens + contextTokens("", visibleMessages(conv), undefined, binding.model);
      lastKnownTokens = 0;
      deltaTokensSinceReport = 0;
      if (!result || afterEstimated > threshold) {
        compactCooldown = true;
      }
    }
  };
  await maybeCompact();

  const stagedThisTurn: string[] = [];
  const origin = { connection: binding.connection, model: binding.model };
  await runAgentLoop({
    maxRounds: MAX_TOOL_ROUNDS,
    signal,
    tools: routedTools,
    toolCtx: ctx,
    async beforeRound(round) {
      if (round > 0) await maybeCompact();
    },
    invokeRound: () => invokeRound(host, state, conv, binding, system, specs, signal),
    onAnswer(answer) {
      recordAnswerUsage(answer, binding);
      lastKnownTokens = totalUsageTokens(answer.usage);
      deltaTokensSinceReport = 0;
      const finalAnswerRecord =
        answer.toolCalls.length === 0 && answer.stopReason === "length"
          ? {
              ...answer,
              text: answer.text.trim()
                ? `${answer.text}\n\n> 本轮输出已达模型单次回复长度上限，发送「继续」即可顺接后文。`
                : "> 本轮输出（含思考过程）已达模型单次回复长度上限，正文未能输出，发送「继续」或调大输出上限后重试。",
            }
          : answer;
      appendMessage(
        conv,
        toAssistantRecord(host.nextId("a"), finalAnswerRecord, deps.clock.now(), origin),
      );
      state.stream = "";
      state.thinkingStream = "";
    },
    async shouldContinueWithoutTools() {
      if (!drainSteering(binding.model)) return false;
      conv.updated = deps.clock.iso();
      await host.saveTurn(state, conv, signal);
      return true;
    },
    onBatchStart(names) {
      task.current = names.join(" / ");
      host.emit(state, { type: "task", task: { ...task } });
    },
    onToolStart: (call) => host.emit(state, { type: "tool", name: call.name, phase: "start" }),
    onToolEnd(call, outcome) {
      let recordedText = outcome.text;
      if (!outcome.isError && modeSpec.inspectToolResult) {
        const activePolicy = findPhasePolicy(modeSpec.phases, resolveBranchCognitivePhase(conv));
        const maxRounds = activePolicy?.maxRevisionRounds;
        if (maxRounds !== undefined && maxRounds > 0) {
          let parsedObj: Record<string, unknown> | undefined;
          try {
            const rawParsed: unknown = JSON.parse(outcome.hostText ?? outcome.text);
            if (isRecord(rawParsed)) parsedObj = rawParsed;
          } catch {
            parsedObj = undefined;
          }
          const signal = parsedObj ? modeSpec.inspectToolResult(call.name, parsedObj) : undefined;
          if (signal) {
            const scope =
              signal.scope?.trim() ||
              send.focus?.chapter ||
              send.focus?.article ||
              conv.scopeRef?.chapterId ||
              conv.scopeRef?.articleId ||
              "current";
            const currentRounds = resolveBranchRevisionRounds(conv);
            let effectiveRound = currentRounds?.[scope] ?? 0;
            if (signal.isRevisionAttempt) {
              const bumped = bumpRevisionRound(currentRounds, scope);
              setBranchRevisionRounds(conv, bumped.map);
              effectiveRound = bumped.round;
              task.revisionRound = effectiveRound;
            }
            const capReached = signal.requiresRevision && effectiveRound >= maxRounds;
            if (signal.isRevisionAttempt || capReached) {
              host.emit(state, {
                type: "revision_guard",
                round: effectiveRound,
                maxRounds,
                scope,
                capReached,
              });
            }
            if (capReached && parsedObj) {
              const hint =
                signal.capReachedHint ??
                `对象 ${scope} 已完成 ${effectiveRound}/${maxRounds} 轮定点审改并复检；请勿继续循环追修，若有误报请说明原因，若有残余真病如实向作者交代后收尾。`;
              recordedText = JSON.stringify({
                ...parsedObj,
                _revisionGuard: {
                  round: effectiveRound,
                  maxRounds,
                  scope,
                  capReached: true,
                  hint,
                },
              });
            }
          }
        }
      }
      deltaTokensSinceReport += estimateTokensRaw(recordedText, binding.model);
      appendMessage(conv, {
        role: "tool",
        id: host.nextId("r"),
        callId: call.id,
        name: call.name,
        text: clipToolOutput(recordedText, outcome.budget ?? 24000),
        ...(outcome.hostText ? { hostText: outcome.hostText } : {}),
        isError: outcome.isError,
        at: deps.clock.now(),
      });
      if (!outcome.isError) {
        task.completed.push(call.name);
        if (stagingTools.has(call.name)) {
          stagedThisTurn.push(call.name);
        }
      }
      host.emit(state, {
        type: "tool",
        name: call.name,
        phase: "end",
        isError: outcome.isError,
      });
    },
    async afterToolBatch() {
      task.current = "";
      const steered = drainSteering(binding.model);
      conv.updated = deps.clock.iso();
      await host.saveTurn(state, conv, signal);
      return { resetLoopGuard: steered };
    },
    appendWrapUpMessage(loopBroken) {
      appendMessage(conv, {
        role: "user",
        id: host.nextId("u"),
        text: loopBroken
          ? "检测到连续重复调用同一工具或交替震荡未取得进展，请立即停止调用工具，直接用中文向作者说明当前卡点、已完成部分与需要作者决定的事项。"
          : "工具调用轮次已达上限，请直接用中文汇总当前完成情况、暂存产物与下一步建议，不要再调用工具。",
        at: deps.clock.now(),
      });
    },
    invokeWrapUpRound: () => invokeRound(host, state, conv, binding, system, specs, signal),
    onWrapUpAnswer(finalAnswer, loopBroken) {
      recordAnswerUsage(finalAnswer, binding);
      const safeFinal = finalAnswer.text.trim()
        ? finalAnswer
        : {
            ...finalAnswer,
            text: [
              loopBroken
                ? "已触发防打转保护并自动停止继续调用工具。"
                : "本轮工具调用已达上限，已自动收束。",
              task.completed.length > 0
                ? `本轮已完成工具：${[...new Set(task.completed)].join("、")}。`
                : "",
              stagedThisTurn.length > 0
                ? `已产出暂存操作：${stagedThisTurn.join("、")}，请在右侧卡片或对应工作区查看确认。`
                : "",
              "请告诉我希望继续推进的具体方向或补充条件。",
            ]
              .filter(Boolean)
              .join("\n"),
          };
      appendMessage(
        conv,
        toAssistantRecord(host.nextId("a"), safeFinal, deps.clock.now(), origin, false),
      );
    },
  });

  signal.throwIfAborted();
  state.closing = true;
  drainSteering(binding.model);
  task.endedAt = deps.clock.now();
  conv.updated = deps.clock.iso();
  await host.saveTurn(state, conv, signal);
  signal.throwIfAborted();
  const view = toChatMessages(activeMessages(conv), {
    proposalKinds: modeSpec.proposalKinds,
  });
  const last = view[view.length - 1];
  if (last && last.role === "assistant") {
    host.emit(state, {
      type: "message_end",
      message: { ...last, cacheTelemetry: computeCacheTelemetry(conv.usage) },
    });
  }
  host.emit(state, { type: "task", task: { ...task } });
  host.emit(state, { type: "end", reason: "done" });
}
