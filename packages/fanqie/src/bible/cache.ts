import fs from "node:fs/promises";
import path from "node:path";
import type { Bible } from "./types.js";

const BIBLE_SIGNATURE_FILES = [
  "entities.json",
  "states.json",
  "threads.json",
  "knowledge.json",
  "chapters.json",
  "rollups.json",
  "style.json",
  "pending.json",
] as const;

const MAX_BIBLE_CACHE = 16;
const sharedCache = new Map<string, { signature: string; bible: Bible }>();

function cacheKey(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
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

export function getCachedBible(dir: string, signature: string): Bible | undefined {
  const key = cacheKey(dir);
  const hit = sharedCache.get(key);
  if (!hit || hit.signature !== signature) return undefined;
  sharedCache.delete(key);
  sharedCache.set(key, hit);
  return structuredClone(hit.bible);
}

export function setCachedBible(dir: string, signature: string, bible: Bible): void {
  const key = cacheKey(dir);
  sharedCache.delete(key);
  sharedCache.set(key, { signature, bible: structuredClone(bible) });
  while (sharedCache.size > MAX_BIBLE_CACHE) {
    const oldest = sharedCache.keys().next();
    if (oldest.done) break;
    sharedCache.delete(oldest.value);
  }
}

export function invalidateBibleCache(dir: string): void {
  sharedCache.delete(cacheKey(dir));
}
