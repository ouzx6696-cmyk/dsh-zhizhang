/** 流水线流式输出专用状态与按帧批处理：与 desktopStore 隔离，避免流式分片触发全壳重渲染。 */
import { createStore, useStoreSelector } from "./createStore";

export interface RunStreamState {
  runId: string;
  stageId: string;
  text: string;
}

interface RunStreamBox {
  current: RunStreamState | null;
}

export const runStreamStore = createStore<RunStreamBox>({ current: null });

export function useRunStream(): RunStreamState | null {
  return useStoreSelector(runStreamStore, (s) => s.current);
}

let frame = 0;
let pending: { runId: string; stageId: string; text: string; reset: boolean } | null = null;

function flushRunStream(): void {
  frame = 0;
  const batch = pending;
  pending = null;
  if (!batch) return;
  runStreamStore.set((box) => {
    const prev =
      !batch.reset &&
      box.current &&
      box.current.runId === batch.runId &&
      box.current.stageId === batch.stageId
        ? box.current.text
        : "";
    const combined = prev + batch.text;
    return {
      current: {
        runId: batch.runId,
        stageId: batch.stageId,
        text: combined.length > 1800 ? combined.slice(-1800) : combined,
      },
    };
  });
}

export function pushRunDelta(runId: string, stageId: string, delta: string, reset = false): void {
  if (!pending || reset || pending.runId !== runId || pending.stageId !== stageId) {
    pending = { runId, stageId, text: delta, reset };
  } else {
    pending.text += delta;
  }
  if (!frame) {
    frame = requestAnimationFrame(flushRunStream);
  }
}

export function clearRunStream(runId?: string): void {
  if (runId) {
    if (pending && pending.runId === runId) {
      pending = null;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }
    if (runStreamStore.get().current?.runId === runId) {
      runStreamStore.set({ current: null });
    }
    return;
  }
  pending = null;
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  if (runStreamStore.get().current !== null) {
    runStreamStore.set({ current: null });
  }
}
