import fs from "node:fs/promises";
import path from "node:path";
import { normalizePathKey } from "@zhizhang/core/fs";
import type { Bible } from "./types.js";

const BIBLE_SIGNATURE_FILES = [
  "entities.json",
  "states.json",
  "threads.json",
  "knowledge.json",
  "chapters.json",
  "rollups.json",
  "hot-state.json",
  "style.json",
  "pending.json",
] as const;

const MAX_BIBLE_CACHE = 16;
const sharedCache = new Map<string, { signature: string; bible: Bible }>();

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze(Reflect.get(value, key));
    }
  }
  return value;
}

export async function bibleDirSignature(dir: string): Promise<string> {
  const stats = await Promise.all(
    BIBLE_SIGNATURE_FILES.map(async (name) => {
      const st = await fs.stat(path.join(dir, name)).catch(() => undefined);
      return st ? `${st.mtimeMs}:${st.ctimeMs}:${st.size}` : "0:0:0";
    }),
  );
  return stats.join("|");
}

/** 命中缓存直接返回深度冻结的只读快照，零 structuredClone 开销。 */
export function getCachedBible(dir: string, signature: string): Bible | undefined {
  const key = normalizePathKey(dir);
  const hit = sharedCache.get(key);
  if (!hit || hit.signature !== signature) return undefined;
  sharedCache.delete(key);
  sharedCache.set(key, hit);
  return hit.bible;
}

export function setCachedBible(dir: string, signature: string, bible: Bible): Bible {
  const key = normalizePathKey(dir);
  const frozen = deepFreeze(structuredClone(bible));
  sharedCache.delete(key);
  sharedCache.set(key, { signature, bible: frozen });
  while (sharedCache.size > MAX_BIBLE_CACHE) {
    const oldest = sharedCache.keys().next();
    if (oldest.done) break;
    sharedCache.delete(oldest.value);
  }
  return frozen;
}

export function invalidateBibleCache(dir: string): void {
  sharedCache.delete(normalizePathKey(dir));
}
