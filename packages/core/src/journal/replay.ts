import fs from "node:fs/promises";
import path from "node:path";
import { classify } from "../errors/classify.js";
import { atomicWrite, retryFsOp } from "../fs/atomic.js";
import { sha256 } from "../fs/hash.js";
import { isEnoent, readTextIfExists } from "../fs/read.js";
import { isPathInsideAnyRootAsync } from "../fs/sandbox.js";
import type { LockService, ResourceKey } from "../lock/index.js";
import { formatTag } from "../paths.js";
import { arr, nullable, obj, record, str, type Parser } from "../schema/parse.js";
import { removeIntentWithRetry, type Intent } from "./intent.js";

const IntentSchema: Parser<Intent> = obj(
  {
    format: formatTag,
    id: str({ min: 1 }),
    writes: arr(
      obj({
        path: str({ min: 1 }),
        beforeHash: nullable(str()),
        after: str(),
      }),
    ),
    meta: record(str()),
  },
  { strict: false },
);

interface ReplayIntentsOptions {
  allowedRoots?: readonly string[];
  allowExtraFile?: (intent: Intent, file: string) => Promise<boolean>;
  lock?: LockService;
  resource?: ResourceKey;
}

async function quarantineConflict(
  journalDir: string,
  entryName: string,
  intentFile: string,
): Promise<void> {
  const conflictDir = path.join(journalDir, "conflicts");
  try {
    await fs.mkdir(conflictDir, { recursive: true });
    await retryFsOp(() => fs.rename(intentFile, path.join(conflictDir, entryName)));
  } catch (error) {
    throw classify(error);
  }
}

async function replayIntentsUnlocked(
  journalDir: string,
  allowedRoots: readonly string[],
  allowExtraFile?: ReplayIntentsOptions["allowExtraFile"],
): Promise<{ resumed: string[]; conflicts: string[] }> {
  const resumed: string[] = [];
  const conflicts: string[] = [];
  const entries = (
    await fs.readdir(journalDir, { withFileTypes: true }).catch((error) => {
      if (isEnoent(error)) return [];
      throw classify(error);
    })
  ).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const intentFile = path.join(journalDir, entry.name);
    if (entry.name.startsWith(".") && entry.name.endsWith(".tmp")) {
      await fs.rm(intentFile, { force: true }).catch(() => undefined);
      continue;
    }
    if (!entry.name.endsWith(".json")) continue;

    // ENOENT 可能来自另一个恢复器；读取故障不能把仍有效的日志移入冲突目录。
    const raw = await readTextIfExists(intentFile);
    if (raw === undefined) continue;
    let intent: Intent;
    try {
      intent = IntentSchema(JSON.parse(raw), intentFile);
    } catch {
      conflicts.push(entry.name);
      await quarantineConflict(journalDir, entry.name, intentFile);
      continue;
    }

    let conflict =
      intent.writes.length === 0 ||
      new Set(intent.writes.map((w) => path.resolve(w.path))).size !== intent.writes.length;
    const pendingWrites: Array<{ path: string; after: string }> = [];
    for (const w of intent.writes) {
      if (
        !(await isPathInsideAnyRootAsync(w.path, allowedRoots)) &&
        !(await allowExtraFile?.(intent, w.path))
      ) {
        conflict = true;
        break;
      }
      const cur = await readTextIfExists(w.path);
      const curHash = cur === undefined ? null : sha256(cur);
      const afterHash = sha256(w.after);
      if (curHash === afterHash) continue;
      if (curHash !== w.beforeHash) {
        conflict = true;
        break;
      }
      pendingWrites.push({ path: w.path, after: w.after });
    }
    if (conflict) {
      conflicts.push(intent.id);
      await quarantineConflict(journalDir, entry.name, intentFile);
      continue;
    }

    // 失败保留原日志。已写入的目标下次由 afterHash 去重，无需覆写。
    for (const w of pendingWrites) await atomicWrite(w.path, w.after);
    await removeIntentWithRetry(intentFile);
    resumed.push(intent.id);
  }
  return { resumed, conflicts };
}

export async function replayIntents(
  journalDir: string,
  options?: ReplayIntentsOptions,
): Promise<{ resumed: string[]; conflicts: string[] }> {
  const allowedRoots =
    options?.allowedRoots && options.allowedRoots.length > 0
      ? options.allowedRoots
      : [path.dirname(path.resolve(journalDir))];
  if (options?.lock && options?.resource) {
    return options.lock.write(options.resource, () =>
      replayIntentsUnlocked(journalDir, allowedRoots, options.allowExtraFile),
    );
  }
  return replayIntentsUnlocked(journalDir, allowedRoots, options?.allowExtraFile);
}
