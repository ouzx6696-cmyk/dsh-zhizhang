/**
 * 流水线阶段实时流式预览节流广播器：
 * 按 (runId, stageId) 独立维护缓冲与 4000 字上限，按 120ms 合并推送，避免并行 fanOut 互相清屏或绕过节流。
 */
import type { DesktopEvent } from "../../shared/events.js";
import type { Target } from "../../shared/views.js";

const FLUSH_INTERVAL_MS = 120;
const MAX_STAGE_PREVIEW_CHARS = 4000;

interface StageBuffer {
  pending: string;
  pendingReset: boolean;
  emittedChars: number;
}

export function createRunDeltaBroadcaster(
  emit: (event: DesktopEvent) => void,
  target: Target,
  runId: string,
) {
  const stages = new Map<string, StageBuffer>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ensureStage = (stageId: string): StageBuffer => {
    let entry = stages.get(stageId);
    if (!entry) {
      entry = { pending: "", pendingReset: false, emittedChars: 0 };
      stages.set(stageId, entry);
    }
    return entry;
  };

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    for (const [stageId, buf] of stages) {
      if (!buf.pending && !buf.pendingReset) continue;
      const delta = buf.pending;
      const reset = buf.pendingReset;
      buf.pending = "";
      buf.pendingReset = false;
      emit({
        kind: "run.delta",
        target,
        runId,
        stageId,
        delta,
        ...(reset ? { reset: true } : {}),
      });
    }
  };

  return {
    startStage(stageId: string) {
      const buf = ensureStage(stageId);
      buf.pending = "";
      buf.pendingReset = true;
      buf.emittedChars = 0;
      flush();
    },
    pushDelta(stageId: string, delta: string) {
      if (!delta) return;
      const buf = ensureStage(stageId);
      const remaining = MAX_STAGE_PREVIEW_CHARS - buf.emittedChars;
      if (remaining <= 0) return;
      const chunk = delta.length > remaining ? delta.slice(0, remaining) : delta;
      buf.pending += chunk;
      buf.emittedChars += chunk.length;
      if (timer === undefined) {
        timer = setTimeout(flush, FLUSH_INTERVAL_MS);
      }
    },
    dispose() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      stages.clear();
    },
  };
}
