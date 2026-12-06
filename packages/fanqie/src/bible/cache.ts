import fs from "node:fs/promises";
import path from "node:path";
import { normalizePathKey } from "@zhizhang/core/fs";
import type { Bible } from "./types.js";

export const BIBLE_FILE_NAME = "bible.json";

export const LEGACY_BIBLE_FILES = [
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

/** 单文件 bible.json 1 次 stat 签名；不存在时返回 undefined 以便判断是否触发 v4 迁移。 */
export async function bibleFileSignature(dir: string): Promise<string | undefined> {
  const st = await fs.stat(path.join(dir, BIBLE_FILE_NAME)).catch(() => undefined);
  return st ? `${st.mtimeMs}:${st.ctimeMs}:${st.size}` : undefined;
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
