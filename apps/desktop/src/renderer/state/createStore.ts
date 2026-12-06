import { useRef, useSyncExternalStore } from "react";

export interface Store<T> {
  subscribe(listener: () => void): () => void;
  get(): T;
  set(patch: Partial<T> | ((state: T) => Partial<T>)): void;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      const changed = Object.entries(next).some(
        ([key, value]) => !Object.is(Reflect.get(state, key), value),
      );
      if (!changed) return;
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  };
}

/** 只订阅组件用到的字段：选择结果按 Object.is 比较，未变化的组件不重渲染。 */
export function useStoreSelector<T extends object, R>(
  store: Store<T>,
  selector: (state: T) => R,
): R {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.get()),
    () => selector(store.get()),
  );
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !Object.is(Reflect.get(a, key), Reflect.get(b, key))) {
      return false;
    }
  }
  return true;
}

/** 浅比较选择器：订阅多字段对象或元组时避免无谓重渲染。 */
export function useStoreShallow<T extends object, R>(
  store: Store<T>,
  selector: (state: T) => R,
): R {
  const prevRef = useRef<{ has: false } | { has: true; value: R }>({ has: false });
  const getSnapshot = () => {
    const next = selector(store.get());
    if (prevRef.current.has && shallowEqual(prevRef.current.value, next)) {
      return prevRef.current.value;
    }
    prevRef.current = { has: true, value: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
