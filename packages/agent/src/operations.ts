import { AppError } from "@zhizhang/core/errors";

/**
 * 操作而非槽位拥有取消令牌。在第一个异步查库前登记，直到后台轮次/维护操作
 * 彻底收尾才删除。stop/idle 只观察调用时的快照，绝不误伤之后的同槽请求。
 */
interface Reservation {
  target: string;
  conversationId?: string;
  controller: AbortController;
  bound: Promise<void>;
  done: Promise<void>;
}

export interface SessionOperation {
  signal: AbortSignal;
  bind(id: string): void;
  follow(task: Promise<void>): void;
}

export function createOperations() {
  const pending = new Set<Reservation>();
  let draining = 0;

  async function track<T>(
    target: string,
    conversationId: string | undefined,
    run: (operation: SessionOperation) => Promise<T>,
    onSettled: () => void,
  ): Promise<T> {
    if (draining) throw new AppError("gate.denied", "正在关闭会话，请稍后重试");
    let bind: (() => void) | undefined;
    let finish: (() => void) | undefined;
    const job: Reservation = {
      target,
      conversationId,
      controller: new AbortController(),
      bound: new Promise<void>((resolve) => {
        bind = resolve;
      }),
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    pending.add(job);
    const release = () => {
      pending.delete(job);
      bind?.();
      finish?.();
      onSettled();
    };
    let background = false;
    try {
      return await run({
        signal: job.controller.signal,
        bind(id) {
          job.conversationId = id;
          bind?.();
        },
        follow(task) {
          background = true;
          void task.then(release, release);
        },
      });
    } finally {
      if (!background) release();
    }
  }

  async function wait(cancel: boolean, target?: string, id?: string): Promise<void> {
    await Promise.all(
      [...pending].map(async (job) => {
        if (target !== undefined && target !== job.target) return;
        // 冷启动的隐式 current 可能是任意 ID。只等它确定身份，不等无关的轮次。
        if (id && !job.conversationId) await job.bound;
        if (id && id !== job.conversationId) return;
        if (cancel) job.controller.abort();
        await job.done;
      }),
    );
  }

  return {
    track,
    wait,
    reserved(target: string, id: string): boolean {
      for (const job of pending) {
        if (job.target === target && (!job.conversationId || id === job.conversationId))
          return true;
      }
      return false;
    },
    async dispose(clear: () => void): Promise<void> {
      draining++;
      try {
        await wait(true);
        clear();
      } finally {
        draining--;
      }
    },
  };
}
