/**
 * 流水线阶段实时流式预览节流广播器：
 * 按 120ms 合并模型增量并通过 run.delta 事件推送给渲染层，单阶段上限 4000 字避免 IPC 洪峰。
 */
import type { DesktopEvent } from "../../shared/events.js";
import type { Target } from "../../shared/views.js";

const FLUSH_INTERVAL_MS = 120;
const MAX_STAGE_PREVIEW_CHARS = 4000;

export function createRunDeltaBroadcaster(
  emit: (event: DesktopEvent) => void,
  target: Target,
  runId: string,
) {
  let stageId = "";
  let pending = "";
  let pendingReset = false;
  let emittedChars = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!stageId || (!pending && !pendingReset)) return;
    const delta = pending;
    const reset = pendingReset;
    pending = "";
    pendingReset = false;
    emit({
      kind: "run.delta",
      target,
      runId,
      stageId,
      delta,
      ...(reset ? { reset: true } : {}),
    });
  };

  return {
    startStage(nextStageId: string) {
      flush();
      stageId = nextStageId;
      pending = "";
      pendingReset = true;
      emittedChars = 0;
      flush();
    },
    pushDelta(nextStageId: string, delta: string) {
      if (!delta) return;
      if (nextStageId !== stageId) {
        this.startStage(nextStageId);
      }
      const remaining = MAX_STAGE_PREVIEW_CHARS - emittedChars - pending.length;
      if (remaining <= 0) return;
      const chunk = delta.length > remaining ? delta.slice(0, remaining) : delta;
      pending += chunk;
      emittedChars += chunk.length;
      if (timer === undefined) {
        timer = setTimeout(flush, FLUSH_INTERVAL_MS);
      }
    },
    dispose() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending = "";
      pendingReset = false;
    },
  };
}
