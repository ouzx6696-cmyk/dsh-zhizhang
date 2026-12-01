import type { Clock } from "../clock.js";
import { AppError, isAppError } from "../errors/app-error.js";
import { createLockService } from "../lock/index.js";
import { loadProfile, methodFor, type Profile } from "../methods/index.js";
import { renderContextPacket, workCacheSessionId, type ContextPacket } from "./context-packet.js";
import { addUsage, emptyUsage, type RunRecord, type StepRecord } from "./record.js";
import type {
  ExecutePipelineOptions,
  FanOutBranch,
  PipelineDefinition,
  PipelineEvent,
  RunCtx,
  StageRunner,
  StageSpec,
} from "./stage.js";
import { transition } from "./state.js";

export interface GatewayLike {
  run(
    role: string,
    req: { system: string; user: string; json?: boolean },
    opts: {
      runId: string;
      stage: string;
      signal: AbortSignal;
      sessionId?: string;
      cacheRetention?: "none" | "short" | "long";
      onDelta?: (delta: string) => void;
      onReset?: () => void;
    },
  ): Promise<{
    text: string;
    usage: { input: number; cachedInput: number; output: number; cacheWrite?: number };
    cost: number | null;
  }>;
}

function normalizeOptions(
  opts?: ((rec: RunRecord) => Promise<void>) | ExecutePipelineOptions,
): ExecutePipelineOptions {
  if (!opts) return {};
  if (typeof opts === "function") return { onPersist: opts };
  return opts;
}

function isAcceptedWithNotes<O>(
  accepted: O | { value: O; notes: string[] },
): accepted is { value: O; notes: string[] } {
  if (typeof accepted !== "object" || accepted === null) return false;
  if (!Object.hasOwn(accepted, "value") || !Object.hasOwn(accepted, "notes")) return false;
  if (Object.keys(accepted).length !== 2) return false;
  return Array.isArray(Reflect.get(accepted, "notes"));
}

function isFatalBranchError(err: unknown): boolean {
  if (!isAppError(err)) return false;
  return (
    err.code === "run.stopped" ||
    err.code === "model.auth" ||
    err.code === "model.balance" ||
    err.spec.kind === "bug"
  );
}

export async function executePipeline<
  Req,
  Res,
  State extends Record<string, unknown> = Record<string, unknown>,
>(
  def: PipelineDefinition<Req, Res, State>,
  record: RunRecord,
  ctx: RunCtx<Req, State>,
  gateway: GatewayLike,
  clock: Clock,
  signal: AbortSignal,
  onPersistOrOpts?: ((rec: RunRecord) => Promise<void>) | ExecutePipelineOptions,
): Promise<RunRecord> {
  const { onPersist, onEvent } = normalizeOptions(onPersistOrOpts);
  let current = record;
  const completedMap = new Map<string, StepRecord>(
    current.steps.filter((s) => s.status === "done").map((s) => [s.id, s]),
  );

  const boundCtx: RunCtx<Req, State> = {
    ...ctx,
    clock: ctx.clock ?? clock,
    lock: ctx.lock ?? createLockService(clock),
  };

  let profilePromise: Promise<Profile | undefined> | undefined;
  function resolveProfile(): Promise<Profile | undefined> {
    if (boundCtx.profile) return Promise.resolve(boundCtx.profile);
    if (!boundCtx.profileRoots) return Promise.resolve(undefined);
    if (!profilePromise) {
      profilePromise = loadProfile(
        boundCtx.target.mode,
        boundCtx.profileId ?? "default",
        boundCtx.profileRoots,
      );
    }
    return profilePromise;
  }

  let persistChain: Promise<void> = Promise.resolve();
  const commit = (mutate: (rec: RunRecord) => RunRecord): Promise<void> => {
    const task = persistChain.then(async () => {
      const next = mutate(current);
      if (onPersist) await onPersist(next);
      current = next;
    });
    persistChain = task.catch(() => {});
    return task;
  };

  const emit = (event: Omit<PipelineEvent, "runId" | "at">) => {
    if (!onEvent) return;
    onEvent({ ...event, runId: current.id, at: clock.iso() });
  };

  const assertNotAborted = () => {
    if (signal.aborted) {
      throw new AppError("run.stopped", "任务已中止");
    }
  };

  async function runSingleStage<I, O>(
    stepId: string,
    spec: StageSpec<I, O, Req, State>,
    packet: ContextPacket,
    branchIndex?: number,
    stageSignal: AbortSignal = signal,
  ): Promise<O> {
    if (stageSignal.aborted) throw new AppError("run.stopped", "任务已中止");
    const prev = completedMap.get(stepId);
    if (prev && prev.status === "done") {
      return prev.output as O;
    }

    const startedAt = clock.iso();
    emit({ type: "stage.start", stageId: stepId, title: spec.title, role: spec.role });
    const rendered = renderContextPacket(packet);

    let method: { text: string; hash: string; omitted: string[] } | undefined;
    if (spec.method) {
      const profile = await resolveProfile();
      if (profile) {
        const vars = spec.method.vars ? spec.method.vars(boundCtx, branchIndex) : undefined;
        method = methodFor(profile, spec.method.stage, vars);
      }
    }

    const hasStaticSystem = Boolean(rendered.system.trim());
    const systemPrompt = hasStaticSystem ? rendered.system : (method?.text ?? "");
    const inputVal = await spec.input(boundCtx, branchIndex);
    const stageMethodBlock =
      hasStaticSystem && method?.text ? `【当前阶段方法与约束】\n${method.text}` : "";
    const userPrompt = [
      stageMethodBlock,
      rendered.user,
      typeof inputVal === "string" ? inputVal : JSON.stringify(inputVal),
      spec.shape,
    ]
      .filter(Boolean)
      .join("\n\n");

    const maxRetries = spec.retries ?? 1;
    let lastErr: unknown;
    let retryFeedback = "";

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (stageSignal.aborted) throw new AppError("run.stopped", "任务已中止");
      try {
        const answer = await gateway.run(
          spec.role,
          {
            system: systemPrompt,
            user: retryFeedback ? `${userPrompt}\n\n${retryFeedback}` : userPrompt,
            json: spec.format === "json",
          },
          {
            runId: current.id,
            stage: stepId,
            sessionId: workCacheSessionId(boundCtx.target),
            signal: stageSignal,
            onDelta: onEvent
              ? (delta) =>
                  emit({
                    type: "stage.delta",
                    stageId: stepId,
                    title: spec.title,
                    role: spec.role,
                    delta,
                  })
              : undefined,
            onReset: onEvent
              ? () =>
                  emit({
                    type: "stage.delta",
                    stageId: stepId,
                    title: spec.title,
                    role: spec.role,
                    delta: "",
                    reset: true,
                  })
              : undefined,
          },
        );
        const step: StepRecord = {
          id: stepId,
          role: spec.role,
          status: "failed",
          ...(method ? { methodHash: method.hash, omitted: method.omitted } : {}),
          usage: { ...answer.usage, cost: answer.cost },
          startedAt,
          finishedAt: clock.iso(),
        };
        await commit((rec) => ({
          ...rec,
          steps: [...rec.steps, step],
          usage: addUsage(rec.usage, step.usage),
          updated: clock.iso(),
        }));
        const parsed = spec.parse(answer.text);
        let finalValue = parsed;
        let notes: string[] | undefined;

        if (spec.accept) {
          const accepted = await spec.accept(parsed, boundCtx);
          if (isAcceptedWithNotes(accepted)) {
            finalValue = accepted.value;
            notes = accepted.notes;
          } else {
            finalValue = accepted as O;
          }
        }

        const completed: StepRecord = {
          ...step,
          status: "done",
          notes,
          output: finalValue,
          finishedAt: clock.iso(),
        };
        completedMap.set(stepId, completed);
        await commit((rec) => ({
          ...rec,
          steps: rec.steps.map((entry) => (entry === step ? completed : entry)),
          updated: clock.iso(),
        }));
        emit({ type: "stage.done", stageId: stepId, title: spec.title, role: spec.role });
        return finalValue;
      } catch (err) {
        lastErr = err;
        if (
          !stageSignal.aborted &&
          isAppError(err) &&
          err.code === "model.output_invalid" &&
          attempt < maxRetries
        ) {
          retryFeedback = `【上一次输出校验失败，请修正以下问题并重新完整输出】\n${err.message.slice(0, 600)}`;
          continue;
        }
        emit({ type: "stage.failed", stageId: stepId, title: spec.title, role: spec.role });
        throw err;
      }
    }
    throw lastErr;
  }

  async function runFanOutEntries<I, O>(
    spec: StageSpec<I, O, Req, State>,
    packet: ContextPacket,
  ): Promise<FanOutBranch<O>[]> {
    assertNotAborted();
    const count = spec.fanOut ? spec.fanOut.count(boundCtx) : 1;
    const allowPartial = Boolean(spec.fanOut?.allowPartial);
    const branchController = allowPartial ? undefined : new AbortController();
    const onParentAbort = () => branchController?.abort(signal.reason);
    if (branchController) {
      if (signal.aborted) branchController.abort(signal.reason);
      else signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const branchSignal = branchController ? branchController.signal : signal;

    try {
      const tasks = Array.from({ length: count }, async (_, idx) => {
        try {
          const value = await runSingleStage(`${spec.id}-${idx}`, spec, packet, idx, branchSignal);
          return { branchIndex: idx, value };
        } catch (err) {
          if (branchController && !branchController.signal.aborted) {
            branchController.abort(err);
          }
          throw err;
        }
      });

      const results = await Promise.allSettled(tasks);
      await persistChain;

      const fulfilled: FanOutBranch<O>[] = [];
      let firstError: unknown;
      let hasError = false;
      for (const result of results) {
        if (result.status === "fulfilled") {
          fulfilled.push(result.value);
        } else {
          if (allowPartial && isFatalBranchError(result.reason)) {
            throw result.reason;
          }
          if (!hasError) {
            hasError = true;
            firstError = result.reason;
          }
        }
      }
      if (allowPartial && !signal.aborted && fulfilled.length > 0) {
        return fulfilled;
      }
      if (hasError) throw firstError;
      return fulfilled;
    } finally {
      if (branchController) {
        signal.removeEventListener("abort", onParentAbort);
      }
    }
  }

  const runner: StageRunner<Req, State> = {
    signal,
    stage: (spec, packet) => runSingleStage(spec.id, spec, packet),
    fanOut: async (spec, packet) => (await runFanOutEntries(spec, packet)).map((b) => b.value),
    fanOutEntries: (spec, packet) => runFanOutEntries(spec, packet),
    local: async (id, fn) => {
      assertNotAborted();
      const prev = completedMap.get(id);
      if (prev && prev.status === "done") return prev.output as Awaited<ReturnType<typeof fn>>;
      const startedAt = clock.iso();
      emit({ type: "stage.start", stageId: id, role: "local" });
      try {
        const out = await fn();
        const step: StepRecord = {
          id,
          role: "local",
          status: "done",
          output: out,
          usage: emptyUsage(),
          startedAt,
          finishedAt: clock.iso(),
        };
        completedMap.set(id, step);
        await commit((rec) => ({
          ...rec,
          steps: [...rec.steps, step],
          updated: clock.iso(),
        }));
        emit({ type: "stage.done", stageId: id, role: "local" });
        return out;
      } catch (err) {
        emit({ type: "stage.failed", stageId: id, role: "local" });
        throw err;
      }
    },
  };

  try {
    const res = await def.run(runner, boundCtx);
    assertNotAborted();
    const delivery = await def.deliver(res, boundCtx);
    await commit((rec) => ({
      ...transition(rec, "awaiting-author", "deliver", clock.iso()),
      delivery,
    }));
    return current;
  } catch (err) {
    if (
      current.state === "awaiting-author" ||
      current.state === "applied" ||
      current.state === "discarded" ||
      current.state === "cancelled"
    ) {
      if (isAppError(err)) throw err;
      throw new AppError("internal", err instanceof Error ? err.message : String(err));
    }
    if (signal.aborted) {
      const targetState = signal.reason === "cancelled" ? "cancelled" : "paused";
      const reason = targetState === "cancelled" ? "cancel" : "author-stop";
      await commit((rec) => transition(rec, targetState, reason, clock.iso()));
      return current;
    }
    if (isAppError(err) && err.spec.pause) {
      await commit((rec) => transition(rec, "paused", err.spec.pause ?? "error", clock.iso()));
      return current;
    }
    await commit((rec) => transition(rec, "failed", "error", clock.iso()));
    if (isAppError(err)) throw err;
    throw new AppError("internal", err instanceof Error ? err.message : String(err));
  }
}
