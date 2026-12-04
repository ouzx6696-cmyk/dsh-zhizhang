import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { createSerialRunner } from "../lock/serial.js";
import { FORMAT_VERSION, formatTag, stateSubpath } from "../paths.js";
import { arr, obj, opt, str, type Infer } from "../schema/parse.js";
import { atomicWrite } from "./atomic.js";
import { readJson } from "./read.js";
import { normalizePathKey } from "./sandbox.js";

const RecentEntrySchema = obj({
  mode: str({ min: 1 }),
  path: str({ min: 1 }),
  title: opt(str()),
  updatedAt: str({ min: 1 }),
});

const RecentFileSchema = obj({
  format: formatTag,
  items: arr(RecentEntrySchema, { max: 50 }),
});

export type RecentEntry = Infer<typeof RecentEntrySchema>;

const recentSerial = createSerialRunner();

const normalizeTargetKey = normalizePathKey;

function recentFile(env?: NodeJS.ProcessEnv, stateRoot?: string): string {
  return stateRoot
    ? path.join(path.resolve(stateRoot), "recent.json")
    : stateSubpath("recent.json", env);
}

export async function loadRecentTargets(
  env?: NodeJS.ProcessEnv,
  stateRoot?: string,
): Promise<RecentEntry[]> {
  const file = recentFile(env, stateRoot);
  const data = await readJson(file, RecentFileSchema);
  return data?.items ?? [];
}

export async function recordRecentTarget(
  entry: Omit<RecentEntry, "updatedAt">,
  nowIso: string,
  env?: NodeJS.ProcessEnv,
  stateRoot?: string,
): Promise<RecentEntry[]> {
  const file = recentFile(env, stateRoot);
  return recentSerial(normalizeTargetKey(file), async () => {
    let existing: RecentEntry[] = [];
    try {
      existing = await loadRecentTargets(env, stateRoot);
    } catch (err) {
      if (!(err instanceof AppError && err.code === "storage.format_unsupported")) {
        throw err;
      }
    }
    const norm = path.resolve(entry.path);
    const key = normalizeTargetKey(norm);
    const next: RecentEntry[] = [
      { ...entry, path: norm, updatedAt: nowIso },
      ...existing.filter((item) => normalizeTargetKey(item.path) !== key),
    ].slice(0, 30);
    await atomicWrite(file, JSON.stringify({ format: FORMAT_VERSION, items: next }, null, 2));
    return next;
  });
}
