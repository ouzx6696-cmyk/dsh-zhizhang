/**
 * 渲染层只读资源缓存 + 并发请求去重：
 * 避免 fanqie.bible.get / fanqie.plan.get / skills.list 等高频只读命令在多组件挂载时重复打满 IPC。
 * 收到 workspace.changed 或 SSE 重连时按作用域精准失效。
 */
import type { CommandResult } from "../../shared/contract/index.js";
import { desktop } from "./desktop";

interface CacheBucket<T> {
  value?: T;
  pending?: Promise<T>;
}

function createResourceBucket<T>() {
  const map = new Map<string, CacheBucket<T>>();
  return {
    get(key: string, loader: () => Promise<T>, force = false): Promise<T> {
      const existing = !force ? map.get(key) : undefined;
      if (existing) {
        if (existing.pending) return existing.pending;
        if (existing.value !== undefined) return Promise.resolve(existing.value);
      }
      const entry: CacheBucket<T> = {};
      const promise = loader()
        .then((result) => {
          if (map.get(key) === entry) {
            entry.value = result;
            entry.pending = undefined;
          }
          return result;
        })
        .catch((err) => {
          if (map.get(key) === entry) map.delete(key);
          throw err;
        });
      entry.pending = promise;
      map.set(key, entry);
      return promise;
    },
    clear() {
      map.clear();
    },
  };
}

const bibleCache = createResourceBucket<CommandResult<"fanqie.bible.get">>();
const planCache = createResourceBucket<CommandResult<"fanqie.plan.get">>();
const skillsCache = createResourceBucket<CommandResult<"skills.list">>();
const inspectCache = createResourceBucket<CommandResult<"fanqie.work.inspect">>();

export function getCachedBible(
  work: string,
  force = false,
): Promise<CommandResult<"fanqie.bible.get">> {
  return bibleCache.get(work, () => desktop.workbench("fanqie.bible.get", { work }), force);
}

export function getCachedPlan(
  work: string,
  force = false,
): Promise<CommandResult<"fanqie.plan.get">> {
  return planCache.get(work, () => desktop.workbench("fanqie.plan.get", { work }), force);
}

export function getCachedSkills(
  mode: "fanqie" | "toutiao",
  force = false,
): Promise<CommandResult<"skills.list">> {
  return skillsCache.get(mode, () => desktop.workbench("skills.list", { mode }), force);
}

export function getCachedWorkInspect(
  work: string,
  options: {
    includeVoiceBaseline?: boolean;
    includeOverdueForeshadowing?: boolean;
    includeSeams?: boolean;
    actId?: string;
  } = { includeVoiceBaseline: true, includeOverdueForeshadowing: true },
  force = false,
): Promise<CommandResult<"fanqie.work.inspect">> {
  const key = JSON.stringify([work, options]);
  return inspectCache.get(
    key,
    () =>
      desktop.workbench("fanqie.work.inspect", {
        work,
        ...options,
      }),
    force,
  );
}

/** 按 workspace.changed 作用域失效缓存；不传参则全部清空（如 SSE 重连 / 切换工作区）。 */
export function invalidateResourceCache(scope?: string): void {
  if (!scope) {
    bibleCache.clear();
    planCache.clear();
    skillsCache.clear();
    inspectCache.clear();
    return;
  }
  if (scope === "bible") {
    bibleCache.clear();
    inspectCache.clear();
  } else if (scope === "skills") {
    skillsCache.clear();
  } else if (scope === "rows" || scope === "chapter") {
    planCache.clear();
    inspectCache.clear();
  }
}
