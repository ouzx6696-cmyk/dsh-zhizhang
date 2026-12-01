/**
 * WorkflowService：每个目标单活、运行记录落盘、暂停/停止/恢复/重试、待作者决定、进度事件发布。
 * kind 从 ModeModule.pipelines 查表；模型调用全部经 ModelGateway（GatewayLike）。
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createSerialRunner, type LockService } from "@zhizhang/core/lock";
import type { Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import type { ProfileRoots } from "@zhizhang/core/methods";
import {
  executePipeline,
  transition,
  type GatewayLike,
  type PipelineDefinition,
  type RunCtx,
  type RunRecord,
} from "@zhizhang/core/pipeline";
import type { ChangeScope, DesktopEvent } from "../shared/events.js";
import type {
  Mode,
  RunDetail,
  RunRef,
  RunSummary,
  RunningRow,
  Target,
  WorkflowAction,
  WorkflowDecision,
  WorkflowRerunOptions,
} from "../shared/views.js";
import { ModeRegistry } from "./modes.js";
import { summarizeRun, targetOfRun, withError, type RunStore } from "./services/runs.js";
import {
  applyRecoveredDelivery,
  buildRerunRecord,
  changeScopeOfKind,
  createInitialRunRecord,
  saveRunWithRetry,
} from "./services/workflow-control.js";
import { createRunDeltaBroadcaster } from "./services/workflow-stream.js";

export interface WorkflowDeps {
  clock: Clock;
  locks?: LockService;
  runs: RunStore;
  gateway(): GatewayLike;
  profileRoots(mode: Mode): ProfileRoots;
  profileId(target: Target): Promise<string>;
  contextTokens?(kind: string): number | undefined;
  libraryRoot?(): string;
  emit(event: DesktopEvent): void;
  onRunningChange?(): void;
  /** 组合根补齐运行环境相关的请求字段（例如随包脚本与方案目录）。 */
  prepareRequest?(kind: string, request: unknown): unknown;
}

interface ActiveRun {
  target: Target;
  runId: string;
  kind: string;
  since: string;
  stage?: string;
  controller: AbortController;
  promise: Promise<RunDetail>;
}

const keyOf = (t: { path: string }) =>
  process.platform === "win32" ? path.resolve(t.path).toLowerCase() : path.resolve(t.path);

export function createWorkflowService(deps: WorkflowDeps) {
  const active = new Map<string, ActiveRun>();
  const serial = createSerialRunner();

  async function contextFor(
    def: PipelineDefinition<unknown, unknown>,
    target: Target,
    request: unknown,
    runId?: string,
  ): Promise<RunCtx> {
    const profileId = await deps.profileId(target);
    const profileRoots = deps.profileRoots(target.mode);
    const resolvedContextTokens = deps.contextTokens?.(def.kind);
    const ctx = await def.context(target, request, {
      workspaceRoot: target.path,
      profileId,
      profileRoots,
      clock: deps.clock,
      lock: deps.locks,
      ...(resolvedContextTokens !== undefined ? { contextTokens: resolvedContextTokens } : {}),
    });
    return {
      ...ctx,
      runId: runId ?? randomUUID(),
      profileId,
      profileRoots,
      libraryRoot: deps.libraryRoot?.(),
      clock: ctx.clock ?? deps.clock,
      lock: ctx.lock ?? deps.locks,
      ...(ctx.contextTokens !== undefined || resolvedContextTokens !== undefined
        ? { contextTokens: ctx.contextTokens ?? resolvedContextTokens }
        : {}),
    };
  }

  function emitRun(detail: RunDetail): void {
    deps.emit({ kind: "run", target: targetOfRun(detail), run: summarizeRun(detail) });
  }

  function emitChanged(target: Target, kind: string, id: string, updated: string): void {
    const scope: ChangeScope = changeScopeOfKind(kind);
    deps.emit({ kind: "workspace.changed", target, revision: `${id}:${updated}`, scope });
  }

  function emitRunning(): void {
    if (deps.onRunningChange) deps.onRunningChange();
    else deps.emit({ kind: "running", rows: rows() });
  }

  function rows(): RunningRow[] {
    return [...active.values()].map((run) => ({
      target: run.target,
      source: "pipeline",
      runId: run.runId,
      kind: run.kind,
      ...(run.stage ? { stage: run.stage } : {}),
      since: run.since,
    }));
  }

  function cancel(ref: RunRef): Promise<RunSummary> {
    return serial(keyOf(ref.target), async () => {
      assertIdle(ref.target);
      const detail = await load(ref);
      const { error: _error, ...record } = detail;
      const next = withError(transition(record, "cancelled", "cancel", deps.clock.iso()));
      await deps.runs.save(next);
      emitRun(next);
      return summarizeRun(next);
    });
  }

  function launch(
    def: PipelineDefinition<unknown, unknown>,
    record: RunRecord,
    ctx: RunCtx,
    target: Target,
  ): ActiveRun {
    const controller = new AbortController();
    const run: ActiveRun = {
      target,
      runId: record.id,
      kind: record.kind,
      since: deps.clock.iso(),
      controller,
      promise: Promise.resolve(withError(record)),
    };
    run.promise = (async (): Promise<RunDetail> => {
      let latest: RunRecord = record;
      let lastPersisted: RunRecord | undefined;
      const streamer = createRunDeltaBroadcaster(deps.emit, target, record.id);
      try {
        latest = await executePipeline(
          def,
          record,
          ctx,
          deps.gateway(),
          deps.clock,
          controller.signal,
          {
            onPersist: async (rec) => {
              latest = rec;
              run.stage = rec.steps[rec.steps.length - 1]?.id;
              if (rec.state === "failed") return;
              lastPersisted = rec;
              const detail = withError(rec);
              await deps.runs.save(detail);
              emitRun(detail);
            },
            onEvent: (event) => {
              if (event.type === "stage.start") {
                run.stage = event.stageId;
                streamer.startStage(event.stageId);
                emitRunning();
              } else if (event.type === "stage.delta") {
                if (event.reset) streamer.startStage(event.stageId);
                if (event.delta) streamer.pushDelta(event.stageId, event.delta);
              }
            },
          },
        );
        const detail = withError(latest);
        if (latest !== lastPersisted) {
          await deps.runs.save(detail);
          emitRun(detail);
        }
        if (latest.state === "awaiting-author") {
          emitChanged(target, latest.kind, latest.id, latest.updated);
        }
        return detail;
      } catch (err) {
        const appErr = classify(err);
        const failed =
          latest.state === "failed" || latest.state === "cancelled" || latest.state === "paused"
            ? latest
            : transition(latest, "failed", "error", deps.clock.iso());
        const detail = withError(failed, { code: appErr.code, message: appErr.message });
        await deps.runs.save(detail);
        emitRun(detail);
        return detail;
      } finally {
        streamer.dispose();
        if (active.get(keyOf(target)) === run) active.delete(keyOf(target));
        emitRunning();
      }
    })();
    active.set(keyOf(target), run);
    emitRunning();
    return run;
  }

  function load(ref: RunRef): Promise<RunDetail> {
    return deps.runs.get(ref.target, ref.runId).then((detail) => {
      if (!detail)
        throw new AppError("input.not_found", `未找到运行记录：${ref.runId}`, { runId: ref.runId });
      return detail;
    });
  }

  function assertIdle(target: Target): void {
    const busy = active.get(keyOf(target));
    if (busy)
      throw new AppError("gate.denied", "当前作品已有运行中的流水线", {
        runId: busy.runId,
        kind: busy.kind,
      });
  }

  async function startRun(target: Target, kind: string, rawRequest: unknown): Promise<ActiveRun> {
    return serial(keyOf(target), async () => {
      const def = ModeRegistry.pipeline(target.mode, kind);
      assertIdle(target);
      const request = def.request(
        deps.prepareRequest ? deps.prepareRequest(kind, rawRequest) : rawRequest,
        "$request",
      );
      const ctx = await contextFor(def, target, request);
      const record = createInitialRunRecord(ctx.runId, kind, target, request, deps.clock.iso());
      await deps.runs.save(withError(record));
      emitRun(withError(record));
      return launch(def, record, ctx, target);
    });
  }

  return {
    async start(target: Target, kind: string, request: unknown): Promise<RunRef> {
      const run = await startRun(target, kind, request);
      return { runId: run.runId, target };
    },

    /** 发起并等待结束（命令式调用与测试用）。 */
    async startAndWait(target: Target, kind: string, request: unknown): Promise<RunDetail> {
      const run = await startRun(target, kind, request);
      return run.promise;
    },

    async control(ref: RunRef, action: WorkflowAction): Promise<RunSummary> {
      const running = active.get(keyOf(ref.target));
      if (action === "pause" || action === "stop") {
        if (running && running.runId === ref.runId) {
          running.controller.abort(action === "stop" ? "cancelled" : "paused");
          return summarizeRun(await running.promise);
        }
        const detail = await load(ref);
        if (action === "stop" && (detail.state === "paused" || detail.state === "failed")) {
          return cancel(ref);
        }
        return summarizeRun(detail);
      }
      return serial(keyOf(ref.target), async () => {
        assertIdle(ref.target);
        const detail = await load(ref);
        if (detail.state !== "paused" && detail.state !== "failed") {
          throw new AppError(
            "run.invalid_transition",
            `运行处于 ${detail.state}，不能${action === "retry" ? "重试" : "恢复"}`,
            { state: detail.state },
          );
        }
        const def = ModeRegistry.pipeline(ref.target.mode, detail.kind);
        const ctx = await contextFor(def, ref.target, detail.request, detail.id);
        const { error: _error, ...record } = detail;
        if (def.recover && (await def.recover(record, ctx)) === "delivered") {
          const recovered = withError(applyRecoveredDelivery(record, action, deps.clock.iso()));
          await deps.runs.save(recovered);
          emitRun(recovered);
          emitChanged(ref.target, recovered.kind, recovered.id, recovered.updated);
          return summarizeRun(recovered);
        }
        const next: RunRecord = {
          ...transition(
            record,
            "running",
            action === "retry" ? "retry" : "resume",
            deps.clock.iso(),
          ),
        };
        await deps.runs.save(withError(next));
        emitRun(withError(next));
        launch(def, next, ctx, ref.target).promise.catch(() => undefined);
        return summarizeRun(withError(next));
      });
    },

    async rerunFrom(ref: RunRef, opts: WorkflowRerunOptions): Promise<RunRef> {
      return serial(keyOf(ref.target), async () => {
        assertIdle(ref.target);
        const detail = await load(ref);
        const next = buildRerunRecord(detail, opts, deps.clock.iso(), randomUUID());
        const def = ModeRegistry.pipeline(ref.target.mode, detail.kind);
        const ctx = await contextFor(def, ref.target, next.request, next.id);
        await deps.runs.save(withError(next));
        emitRun(withError(next));
        launch(def, next, ctx, ref.target).promise.catch(() => undefined);
        return { runId: next.id, target: ref.target };
      });
    },

    async decide(ref: RunRef, decision: WorkflowDecision): Promise<RunSummary> {
      return serial(keyOf(ref.target), async () => {
        assertIdle(ref.target);
        const detail = await load(ref);
        const { error: _error, ...record } = detail;
        const next = transition(
          record,
          decision === "apply" ? "applied" : "discarded",
          decision,
          deps.clock.iso(),
        );
        if (decision === "apply") {
          const def = ModeRegistry.pipeline(ref.target.mode, detail.kind);
          if (def.apply) {
            const ctx = await contextFor(def, ref.target, detail.request, detail.id);
            ctx.state = Object.fromEntries(
              record.steps.filter((s) => s.status === "done").map((s) => [s.id, s.output]),
            );
            await def.apply(record, decision, ctx);
          }
        }
        const saved = withError(next);
        await saveRunWithRetry(deps.runs, deps.clock, saved);
        emitRun(saved);
        emitChanged(ref.target, next.kind, next.id, next.updated);
        return summarizeRun(saved);
      });
    },

    async get(ref: RunRef): Promise<RunDetail | null> {
      return (await deps.runs.get(ref.target, ref.runId)) ?? null;
    },

    async history(target: Target): Promise<RunSummary[]> {
      return deps.runs.listSummaries
        ? deps.runs.listSummaries(target)
        : (await deps.runs.list(target)).map(summarizeRun);
    },
    running: rows,
    /** 启动时把上次进程遗留的 running 记录标记为中断（可恢复）。 */
    async recoverInterrupted(): Promise<RunSummary[]> {
      const out: RunSummary[] = [];
      const candidates = deps.runs.listRunning
        ? await deps.runs.listRunning()
        : await deps.runs.listAll();
      for (const detail of candidates) {
        if (detail.state !== "running" || active.has(keyOf(detail.target))) continue;
        const { error: _error, ...record } = detail;
        const paused = withError(transition(record, "paused", "interrupted", deps.clock.iso()));
        await deps.runs.save(paused);
        out.push(summarizeRun(paused));
      }
      return out;
    },

    /** 中断的运行由作者放弃：标记为 cancelled。 */
    cancel,

    async stopAll(): Promise<void> {
      const runs = [...active.values()];
      for (const run of runs) run.controller.abort();
      await Promise.all(runs.map((run) => run.promise));
    },
  };
}

export type WorkflowService = ReturnType<typeof createWorkflowService>;
