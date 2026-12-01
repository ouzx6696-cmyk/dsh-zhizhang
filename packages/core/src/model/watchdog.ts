import { AppError } from "../errors/app-error.js";

export const DEFAULT_FIRST_EVENT_MS = 6 * 60 * 1000;
export const DEFAULT_IDLE_MS = 150 * 1000;

export function createWatchdog(
  parentSignal: AbortSignal,
  firstEventMs = DEFAULT_FIRST_EVENT_MS,
  idleMs = DEFAULT_IDLE_MS,
) {
  const controller = new AbortController();
  let seenFirst = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const onParentAbort = () => {
    disposed = true;
    clearTimer();
    controller.abort(parentSignal.reason ?? new AppError("run.stopped", "请求已中止"));
  };

  const arm = (ms: number) => {
    if (disposed || controller.signal.aborted) return;
    clearTimer();
    timer = setTimeout(() => {
      if (disposed) return;
      controller.abort(new AppError("model.stalled", "模型流式响应超时"));
    }, ms);
  };

  if (parentSignal.aborted) {
    onParentAbort();
  } else {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
    arm(firstEventMs);
  }

  return {
    signal: controller.signal,
    poke() {
      if (disposed || controller.signal.aborted) return;
      seenFirst = true;
      arm(idleMs);
    },
    hasSeenFirst: () => seenFirst,
    dispose() {
      disposed = true;
      clearTimer();
      parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}
