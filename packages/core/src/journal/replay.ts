import fs from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "../fs/atomic.js";
import { sha256 } from "../fs/hash.js";
import { isEnoent } from "../fs/read.js";
import { resolveInsideAsync } from "../fs/sandbox.js";
import type { LockService, ResourceKey } from "../lock/index.js";
import { formatTag } from "../paths.js";
import { arr, nullable, obj, record, str, type Parser } from "../schema/parse.js";
import type { Intent } from "./intent.js";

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
  lock?: LockService;
  resource?: ResourceKey;
}

async function isPathInsideRoots(filePath: string, roots: readonly string[]): Promise<boolean> {
  const resolved = path.resolve(filePath);
  for (const root of roots) {
    const base = path.resolve(root);
    const rel = path.relative(base, resolved);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      continue;
    }
    try {
      await resolveInsideAsync(base, rel);
      return true;
    } catch {
      // continue checking remaining roots
    }
  }
  return false;
}

async function quarantineConflict(
  journalDir: string,
  entryName: string,
  intentFile: string,
): Promise<void> {
  const conflictDir = path.join(journalDir, "conflicts");
  await fs.mkdir(conflictDir, { recursive: true }).catch(() => undefined);
  await fs.rename(intentFile, path.join(conflictDir, entryName)).catch(() => undefined);
}

const REPLAY_RM_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const REPLAY_RM_DELAYS_MS = [25, 50, 100, 200];

async function removeIntentWithRetry(filePath: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rm(filePath, { force: true });
      return;
    } catch (err) {
      const code = typeof err === "object" && err !== null ? Reflect.get(err, "code") : undefined;
      const delay = REPLAY_RM_DELAYS_MS[attempt];
      if (typeof code === "string" && REPLAY_RM_RETRY_CODES.has(code) && delay !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw err;
    }
  }
}

async function replayIntentsUnlocked(
  journalDir: string,
  allowedRoots: readonly string[],
): Promise<{ resumed: string[]; conflicts: string[] }> {
  const resumed: string[] = [];
  const conflicts: string[] = [];
  const entries = (await fs.readdir(journalDir, { withFileTypes: true }).catch(() => [])).sort(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const intentFile = path.join(journalDir, entry.name);
    if (entry.name.startsWith(".") && entry.name.endsWith(".tmp")) {
      await fs.rm(intentFile, { force: true }).catch(() => undefined);
      continue;
    }
    if (!entry.name.endsWith(".json")) continue;

    const raw = await fs.readFile(intentFile, "utf8").catch(() => undefined);
    if (!raw || !raw.trim()) {
      conflicts.push(entry.name);
      await quarantineConflict(journalDir, entry.name, intentFile);
      continue;
    }
    let intent: Intent;
    try {
      intent = IntentSchema(JSON.parse(raw), intentFile);
    } catch {
      conflicts.push(entry.name);
      await quarantineConflict(journalDir, entry.name, intentFile);
      continue;
    }

    let conflict = false;
    const pendingWrites: Array<{ path: string; after: string }> = [];
    for (const w of intent.writes) {
      if (!(await isPathInsideRoots(w.path, allowedRoots))) {
        conflict = true;
        break;
      }
      let cur: string | null;
      try {
        cur = await fs.readFile(w.path, "utf8");
      } catch (err) {
        if (!isEnoent(err)) {
          conflict = true;
          break;
        }
        cur = null;
      }
      const curHash = cur === null ? null : sha256(cur);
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

    try {
      for (const w of pendingWrites) {
        await atomicWrite(w.path, w.after);
      }
      await removeIntentWithRetry(intentFile);
      resumed.push(intent.id);
    } catch {
      conflicts.push(intent.id);
    }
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
      replayIntentsUnlocked(journalDir, allowedRoots),
    );
  }
  return replayIntentsUnlocked(journalDir, allowedRoots);
}
