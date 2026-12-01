import { AsyncLocalStorage } from "node:async_hooks";
import { AppError } from "../errors/app-error.js";

export function createSerialRunner() {
  const tails = new Map<string, Promise<unknown>>();
  const activeKeys = new AsyncLocalStorage<Set<string>>();

  return async function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const held = activeKeys.getStore();
    if (held?.has(key)) {
      throw new AppError("internal", `Serial runner re-entrancy deadlock on key: ${key}`, { key });
    }
    const prev = tails.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => {
        const nextHeld = new Set(held);
        nextHeld.add(key);
        return activeKeys.run(nextHeld, fn);
      });
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    try {
      return await next;
    } finally {
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    }
  };
}
