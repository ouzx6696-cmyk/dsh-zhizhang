import { AppError } from "../errors/app-error.js";

export interface ConcurrencyConfig {
  globalConcurrency: number;
  perRunConcurrency: number;
}

export interface ConcurrencyLimiter {
  run<T>(scope: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  stats(): { active: number; queued: number };
}

interface Waiter {
  scope: string;
  signal: AbortSignal;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/** 两级异步并发限流器（全局上限 + 单会话/单任务上限），支持 AbortSignal 排队取消。 */
export function createConcurrencyLimiter(config: ConcurrencyConfig): ConcurrencyLimiter {
  const globalMax = Number.isFinite(config.globalConcurrency)
    ? Math.max(1, Math.floor(config.globalConcurrency))
    : 1;
  const perScopeMax = Number.isFinite(config.perRunConcurrency)
    ? Math.max(1, Math.floor(config.perRunConcurrency))
    : 1;
  let active = 0;
  const activeByScope = new Map<string, number>();
  const queue: Waiter[] = [];

  const dispatch = () => {
    while (active < globalMax && queue.length > 0) {
      const idx = queue.findIndex(
        (w) => !w.signal.aborted && (activeByScope.get(w.scope) ?? 0) < perScopeMax,
      );
      if (idx === -1) break;
      const [waiter] = queue.splice(idx, 1);
      active += 1;
      activeByScope.set(waiter.scope, (activeByScope.get(waiter.scope) ?? 0) + 1);
      waiter.resolve();
    }
  };

  const acquire = (scope: string, signal: AbortSignal): Promise<() => void> => {
    if (signal.aborted) return Promise.reject(new AppError("run.stopped", "请求已中止"));
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        scope,
        signal,
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve(() => {
            active = Math.max(0, active - 1);
            const cur = activeByScope.get(scope) ?? 1;
            if (cur <= 1) activeByScope.delete(scope);
            else activeByScope.set(scope, cur - 1);
            dispatch();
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
      dispatch();
    });
  };

  return {
    async run(scope, fn, signal) {
      const effSignal = signal ?? new AbortController().signal;
      const release = await acquire(scope, effSignal);
      try {
        return await fn();
      } finally {
        release();
      }
    },
    stats: () => ({ active, queued: queue.length }),
  };
}
