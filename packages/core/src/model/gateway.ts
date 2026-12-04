import type { Clock } from "../clock.js";
import { AppError } from "../errors/app-error.js";
import type { ModelTier } from "../tool/roles.js";
import type { ModelAnswer, ModelPort, ModelRequest, StreamEvent } from "./port.js";
import { calculateCost, type ModelPrice } from "./price.js";
import { withRetry } from "./retry.js";
import { createWatchdog } from "./watchdog.js";

export interface RoleBinding {
  connection: string;
  model: string;
  thinking?: "off" | "low" | "high";
  temperature?: number;
  price?: ModelPrice;
}

export interface GatewayConfig {
  globalConcurrency: number;
  perRunConcurrency: number;
  roles: Record<string, RoleBinding>;
  requireExplicitBinding?: boolean;
  cacheRetention?: "none" | "short" | "long";
}

interface Waiter {
  runId: string;
  signal: AbortSignal;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export interface ModelGateway {
  run(
    tier: ModelTier,
    req: Omit<ModelRequest, "connection" | "model">,
    opts: {
      runId: string;
      stage: string;
      signal: AbortSignal;
      sessionId?: string;
      cacheRetention?: "none" | "short" | "long";
      onDelta?: (delta: string) => void;
      onReset?: () => void;
    },
  ): Promise<ModelAnswer>;
  session<T>(
    tier: ModelTier,
    fn: (port: ModelPort) => Promise<T>,
    opts: { scope: string; signal?: AbortSignal },
  ): Promise<T>;
  stats(): { active: number; queued: number };
}

export function createModelGateway(
  port: ModelPort,
  config: GatewayConfig,
  clock: Clock,
): ModelGateway {
  const globalConcurrency = Math.max(1, Math.floor(config.globalConcurrency));
  const perRunConcurrency = Math.max(1, Math.floor(config.perRunConcurrency));
  let active = 0;
  const activeByRun = new Map<string, number>();
  const queue: Waiter[] = [];

  const tryDispatch = () => {
    while (active < globalConcurrency && queue.length > 0) {
      const idx = queue.findIndex((w) => {
        if (w.signal.aborted) return false;
        const per = activeByRun.get(w.runId) ?? 0;
        return per < perRunConcurrency;
      });
      if (idx === -1) break;
      const [waiter] = queue.splice(idx, 1);
      active += 1;
      activeByRun.set(waiter.runId, (activeByRun.get(waiter.runId) ?? 0) + 1);
      waiter.resolve();
    }
  };

  const acquire = (runId: string, signal: AbortSignal): Promise<() => void> => {
    if (signal.aborted) {
      return Promise.reject(new AppError("run.stopped", "请求已中止"));
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        runId,
        signal,
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve(() => {
            active = Math.max(0, active - 1);
            const cur = activeByRun.get(runId) ?? 1;
            if (cur <= 1) activeByRun.delete(runId);
            else activeByRun.set(runId, cur - 1);
            tryDispatch();
          });
        },
        reject,
      };
      const onAbort = () => {
        const i = queue.indexOf(waiter);
        if (i !== -1) queue.splice(i, 1);
        reject(new AppError("run.stopped", "请求已中止"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
      tryDispatch();
    });
  };

  const resolveBinding = (tier: string): RoleBinding => {
    const direct = Object.hasOwn(config.roles, tier) ? config.roles[tier] : undefined;
    if (direct) return direct;
    if (config.requireExplicitBinding) {
      throw new AppError("model.auth", `档位 ${tier} 尚未配置模型连接`, { tier });
    }
    const primary = Object.hasOwn(config.roles, "primary") ? config.roles.primary : undefined;
    if (primary) return primary;
    return { connection: "default", model: "default" };
  };

  const computeCost = (binding: RoleBinding, answer: ModelAnswer): number | null => {
    if (answer.cost !== null) return answer.cost;
    return calculateCost(answer.usage, binding.price);
  };

  const runWatched = async (
    request: ModelRequest,
    parentSignal: AbortSignal,
    onEvent: (event: StreamEvent) => void,
  ): Promise<ModelAnswer> => {
    const wd = createWatchdog(parentSignal);
    try {
      return await port.stream(request, wd.signal, (event) => {
        wd.poke();
        onEvent(event);
      });
    } catch (err) {
      if (parentSignal.aborted) {
        throw new AppError("run.stopped", "请求已中止");
      }
      if (wd.signal.aborted) {
        throw wd.signal.reason instanceof AppError
          ? wd.signal.reason
          : new AppError("model.stalled", "模型流式响应超时");
      }
      throw err;
    } finally {
      wd.dispose();
    }
  };

  return {
    async run(role, req, opts) {
      const binding = resolveBinding(role);
      const release = await acquire(opts.runId, opts.signal);
      try {
        const answer = await withRetry(
          () =>
            runWatched(
              {
                ...req,
                connection: binding.connection,
                model: binding.model,
                thinking: req.thinking ?? binding.thinking,
                temperature: req.temperature ?? binding.temperature,
                sessionId: req.sessionId ?? opts.sessionId ?? opts.runId,
                cacheRetention:
                  req.cacheRetention ?? opts.cacheRetention ?? config.cacheRetention ?? "long",
              },
              opts.signal,
              (event) => {
                if (event.type === "delta" && event.text) {
                  opts.onDelta?.(event.text);
                }
              },
            ),
          clock,
          opts.signal,
          0.2,
          opts.onReset,
        );
        const cost = computeCost(binding, answer);
        return { ...answer, cost };
      } finally {
        release();
      }
    },

    async session(role, fn, opts) {
      const signal = opts.signal ?? new AbortController().signal;
      const release = await acquire(`session:${opts.scope}`, signal);
      try {
        const watchedPort: ModelPort = {
          stream: async (req, portSignal, onDelta) => {
            const linked = new AbortController();
            const abortLinked = () => linked.abort(signal.reason);
            const abortFromPort = () => linked.abort(portSignal.reason);
            if (signal.aborted) linked.abort(signal.reason);
            else if (portSignal.aborted) linked.abort(portSignal.reason);
            signal.addEventListener("abort", abortLinked, { once: true });
            portSignal.addEventListener("abort", abortFromPort, { once: true });
            try {
              return await runWatched(req, linked.signal, (delta) => onDelta?.(delta));
            } finally {
              signal.removeEventListener("abort", abortLinked);
              portSignal.removeEventListener("abort", abortFromPort);
            }
          },
        };
        return await fn(watchedPort);
      } finally {
        release();
      }
    },

    stats() {
      return { active, queued: queue.length };
    },
  };
}
