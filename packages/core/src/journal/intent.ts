import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { atomicWrite } from "../fs/atomic.js";
import { sha256 } from "../fs/hash.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { resolveResourcePathAsync } from "../fs/sandbox.js";
import type { LockService, ResourceKey } from "../lock/index.js";
import type { FormatVersion } from "../paths.js";

export interface IntentWrite {
  path: string;
  beforeHash: string | null;
  after: string;
}

export interface Intent {
  format: FormatVersion;
  id: string;
  writes: IntentWrite[];
  meta: Record<string, string>;
}

const RM_RETRY_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

async function removeIntentWithRetry(file: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rm(file, { force: true });
      return;
    } catch (err) {
      const code = typeof err === "object" && err !== null ? Reflect.get(err, "code") : undefined;
      if (typeof code !== "string" || !RM_RETRY_CODES.has(code) || attempt === 4) {
        throw classify(err);
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

export async function makeIntentWrite(file: string, after: string): Promise<IntentWrite> {
  const prev = await readTextIfExists(file);
  return {
    path: file,
    beforeHash: prev === undefined ? null : sha256(prev),
    after,
  };
}

export async function commitIntent(
  journalDir: string,
  intent: Intent,
  lock: LockService,
  resource: ResourceKey,
): Promise<void> {
  const intentFile = await resolveResourcePathAsync(journalDir, `${intent.id}.json`);
  const seenPaths = new Set<string>();
  for (const w of intent.writes) {
    const resolved = path.resolve(w.path);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seenPaths.has(key)) {
      throw new AppError("input.invalid", `写入意图存在重复目标路径：${w.path}`, { path: w.path });
    }
    seenPaths.add(key);
  }

  return lock.write(resource, async () => {
    for (const w of intent.writes) {
      const ok = await verifyBeforeHash(w.path, w.beforeHash);
      if (!ok) {
        throw new AppError("storage.conflict", "写入目标已被外部修改，已中止提交", {
          path: w.path,
          intentId: intent.id,
        });
      }
    }
    await fs.mkdir(journalDir, { recursive: true });
    await atomicWrite(intentFile, JSON.stringify(intent, null, 2));
    for (const w of intent.writes) {
      await atomicWrite(w.path, w.after);
    }
    await removeIntentWithRetry(intentFile);
  });
}

export async function verifyBeforeHash(file: string, expected: string | null): Promise<boolean> {
  try {
    const content = await fs.readFile(file, "utf8");
    return expected !== null && sha256(content) === expected;
  } catch (err) {
    if (isEnoent(err)) return expected === null;
    throw classify(err);
  }
}
