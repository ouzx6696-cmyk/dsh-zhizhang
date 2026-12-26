import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isEnoent,
  readTextIfExists,
  resolveInsideAsync,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { removeChapterIndexEntries } from "../storage/chapter-index.js";
import { assertCurrentChapterWritable, replayProtectedWorkIntents } from "./chapter-protection.js";
import { readWorkMeta } from "../storage/work.js";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { arr, bool, obj, opt, str } from "@zhizhang/core/schema";
import { invalidateBibleCache } from "../bible/cache.js";
import { serializeBibleDocument, validateBible } from "../bible/io.js";
import { createBibleStore } from "../bible/store.js";
import type { Bible } from "../bible/types.js";
import { listChapters } from "./chapter.js";
import { checkMergeExtras, verifyBackup, prepareRollback } from "./merge-snapshot.js";
import { remapCandidateDirs } from "./merge-artifacts.js";

export type MergePostCommitStep =
  "remove_obsolete" | "sync_index" | "remap_candidates" | "replace_bible";

export const ALL_MERGE_STEPS: readonly MergePostCommitStep[] = [
  "remove_obsolete",
  "sync_index",
  "remap_candidates",
  "replace_bible",
];

export interface PendingMergeRecord {
  workPath: string;
  backupDir: string;
  keptChapterId: string;
  intentId?: string;
  commitDone?: boolean;
  backupHash?: string;
  preparedCandidates?: boolean;
  nextBibleHash?: string;
  rollbackStarted?: boolean;
  targets?: Array<{ file: string; hash: string }>;
  keptAfterHash?: string;
  removedIds: string[];
  obsoleteIds: string[];
  writtenIds: string[];
  backedUpIds: string[];
  renumbered: Array<{ from: string; to: string }>;
  completedSteps: string[];
  createdAt: string;
}

export interface PendingMergeSummary {
  rollback?: { revision: string; files: string[] };
  rollbackError?: string;
  rollbackStarted?: boolean;
  workPath: string;
  backupDir: string;
  keptChapterId: string;
  completedSteps: string[];
  remainingSteps: string[];
  createdAt: string;
}

export interface MergePostCommitHooks {
  beforeStep?: (step: MergePostCommitStep) => Promise<void> | void;
}

const PendingMergeSchema = obj({
  workPath: str({ min: 1 }),
  backupDir: str({ min: 1 }),
  keptChapterId: str({ min: 1 }),
  intentId: opt(str({ min: 1 })),
  commitDone: opt(bool),
  backupHash: opt(str()),
  preparedCandidates: opt(bool),
  nextBibleHash: opt(str()),
  rollbackStarted: opt(bool),
  targets: opt(arr(obj({ file: str({ min: 1 }), hash: str({ min: 1 }) }))),
  keptAfterHash: opt(str({ min: 1 })),
  removedIds: arr(str({ min: 1 })),
  obsoleteIds: arr(str({ min: 1 })),
  writtenIds: arr(str({ min: 1 })),
  backedUpIds: arr(str({ min: 1 })),
  renumbered: arr(obj({ from: str({ min: 1 }), to: str({ min: 1 }) })),
  completedSteps: arr(str({ min: 1 })),
  createdAt: str({ min: 1 }),
});

const PENDING_FILE = "pending.json";
const NEXT_BIBLE_FILE = "next-bible.json";

export async function writePendingMerge(
  record: PendingMergeRecord,
  nextBible?: Bible,
): Promise<void> {
  await atomicWrite(path.join(record.backupDir, PENDING_FILE), JSON.stringify(record, null, 2));
  if (nextBible) {
    await atomicWrite(
      path.join(record.backupDir, NEXT_BIBLE_FILE),
      JSON.stringify(nextBible, null, 2),
    );
  }
}

async function readPendingMerge(backupDir: string): Promise<PendingMergeRecord> {
  const raw = await readTextIfExists(path.join(backupDir, PENDING_FILE));
  if (raw === undefined) {
    throw new AppError("input.not_found", `未找到待收尾的合章标记：${backupDir}`, { backupDir });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError("storage.format_unsupported", "合章收尾标记损坏，无法解析", { backupDir });
  }
  return PendingMergeSchema(parsed, PENDING_FILE);
}

function mergeConflict(record: PendingMergeRecord, file?: string) {
  return new AppError(
    "storage.conflict",
    "合章记录不完整或文件已变化，已停止收尾。请对照备份保留新稿。",
    { backupDir: record.backupDir, file },
  );
}

async function verifyProtection(workPath: string, record: PendingMergeRecord) {
  const meta = await readWorkMeta(workPath);
  const affected = new Set([
    record.keptChapterId,
    ...record.backedUpIds,
    ...record.writtenIds,
    ...record.obsoleteIds,
    ...record.removedIds,
    ...record.renumbered.flatMap((r) => [r.from, r.to]),
  ]);
  for (const id of affected) await assertCurrentChapterWritable(workPath, id, meta);
}

async function verifyMergeFiles(workPath: string, record: PendingMergeRecord) {
  await verifyProtection(workPath, record);
  if (!record.targets?.length || !record.intentId) throw mergeConflict(record);
  const conflict = await resolveResourcePathAsync(
    workPath,
    ".journal",
    "conflicts",
    record.intentId + ".json",
  );
  if ((await readTextIfExists(conflict)) !== undefined) throw mergeConflict(record, conflict);
  const files = new Set<string>();
  for (const target of record.targets) {
    const file = await resolveInsideAsync(workPath, target.file);
    const raw = await readTextIfExists(file);
    if (raw === undefined || sha256(raw) !== target.hash) throw mergeConflict(record, target.file);
    files.add(file);
  }
  for (const id of record.writtenIds) {
    const file = await resolveResourcePathAsync(workPath, "chapters", id + ".md");
    if (!files.has(file)) throw mergeConflict(record, file);
  }
  for (const id of record.obsoleteIds) {
    const file = await resolveResourcePathAsync(workPath, "chapters", id + ".md");
    const backup = await resolveResourcePathAsync(record.backupDir, "chapters", id + ".md");
    const current = await readTextIfExists(file);
    const original = await readTextIfExists(backup);
    if (
      files.has(file) ||
      original === undefined ||
      (current !== undefined &&
        (current !== original || record.completedSteps.includes("remove_obsolete")))
    )
      throw mergeConflict(record, file);
  }
}

/**
 * 幂等执行合章提交后的 4 个收尾步骤：每步完成后更新 pending.json，全部完成后删除标记。
 * 任一步失败均抛出携带 backupDir / completedSteps / failedStep / remainingSteps 的结构化错误。
 */
export async function executeMergePostCommit(
  workPath: string,
  record: PendingMergeRecord,
  nextBible: Bible,
  lock: LockService,
  clock: Clock,
  hooks?: MergePostCommitHooks,
): Promise<void> {
  await verifyMergeFiles(workPath, record);
  const nextHash = sha256(serializeBibleDocument(nextBible));
  await checkMergeExtras(workPath, record, nextHash);
  const completed = new Set(record.completedSteps);
  for (const step of ALL_MERGE_STEPS) {
    if (completed.has(step)) continue;
    try {
      await hooks?.beforeStep?.(step);
      if (step === "remove_obsolete") {
        await verifyMergeFiles(workPath, record);
        await Promise.all(
          record.obsoleteIds.map(async (id) => {
            const filePath = await resolveResourcePathAsync(workPath, "chapters", `${id}.md`);
            await fs.rm(filePath, { force: true });
          }),
        );
      } else if (step === "sync_index") {
        await listChapters(workPath);
        await removeChapterIndexEntries(workPath, record.obsoleteIds);
      } else if (step === "remap_candidates") {
        await verifyBackup(record);
        await checkMergeExtras(workPath, record, nextHash);
        await remapCandidateDirs(
          workPath,
          record.backupDir,
          record.removedIds,
          record.renumbered,
          record.preparedCandidates,
        );
      } else {
        await checkMergeExtras(workPath, record, nextHash);
        const bibleStore = createBibleStore(lock, clock);
        await bibleStore.replace(workPath, nextBible, {
          operation: "chapter.merge",
          keptChapterId: record.keptChapterId,
        });
      }
      completed.add(step);
      record.completedSteps = [...completed];
      await writePendingMerge(record);
    } catch (err) {
      const remainingSteps = ALL_MERGE_STEPS.filter((s) => !completed.has(s));
      throw new AppError(
        "storage.io",
        `合章收尾在「${step}」阶段中断，原稿已备份于 ${record.backupDir}，可在存储健康中继续收尾或回滚`,
        {
          backupDir: record.backupDir,
          failedStep: step,
          completedSteps: [...completed],
          remainingSteps,
          cause: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }
  await fs.rm(path.join(record.backupDir, PENDING_FILE), { force: true });
  await fs.rm(path.join(record.backupDir, NEXT_BIBLE_FILE), { force: true });
}

export async function listPendingMerges(workPath: string): Promise<PendingMergeSummary[]> {
  const historyDir = await resolveInsideAsync(workPath, "history");
  let entries: string[];
  try {
    entries = await fs.readdir(historyDir);
  } catch (err) {
    if (isEnoent(err)) return [];
    throw classify(err);
  }
  const out: PendingMergeSummary[] = [];
  for (const name of entries) {
    if (!name.startsWith("merge-")) continue;
    const backupDir = path.join(historyDir, name);
    const raw = await readTextIfExists(path.join(backupDir, PENDING_FILE));
    if (raw === undefined) continue;
    try {
      const rec = PendingMergeSchema(JSON.parse(raw), PENDING_FILE);
      rec.backupDir = backupDir;
      const preview = await prepareRollback(workPath, rec)
        .then((plan) => ({ rollback: plan.preview }))
        .catch((error) => ({
          rollbackError: error instanceof AppError ? error.message : "无法核验备份，请检查文件权限",
        }));
      const done = new Set(rec.completedSteps);
      out.push({
        workPath,
        backupDir,
        keptChapterId: rec.keptChapterId,
        ...preview,
        rollbackStarted: rec.rollbackStarted,
        completedSteps: rec.completedSteps,
        remainingSteps: ALL_MERGE_STEPS.filter((s) => !done.has(s)),
        createdAt: rec.createdAt,
      });
    } catch {
      out.push({
        workPath,
        backupDir,
        keptChapterId: name,
        completedSteps: [],
        remainingSteps: [...ALL_MERGE_STEPS],
        createdAt: "",
        rollbackError: "合章记录损坏，请保留原稿并手动核对备份",
      });
    }
  }
  return out;
}

function parseSavedBible(raw: string): Bible {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError("storage.format_unsupported", "预计算设定集快照损坏，建议改为从备份回滚");
  }
  return validateBible(parsed, NEXT_BIBLE_FILE);
}

export async function resumePendingMerge(
  workPath: string,
  backupDir: string,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
  hooks?: MergePostCommitHooks,
): Promise<void> {
  const safeBackup = await resolveInsideAsync(workPath, path.relative(workPath, backupDir));
  return lock.write({ kind: "work", path: workPath }, async () => {
    const rec = await readPendingMerge(safeBackup);
    rec.backupDir = safeBackup;
    if (!rec.targets?.length || rec.rollbackStarted) throw mergeConflict(rec);
    await verifyProtection(workPath, rec);
    await verifyBackup(rec);
    const snapshot = await readTextIfExists(path.join(safeBackup, NEXT_BIBLE_FILE));
    if (!snapshot || sha256(snapshot) !== rec.nextBibleHash) throw mergeConflict(rec);
    const nextBible = parseSavedBible(snapshot);
    if (rec.commitDone === false) {
      if (rec.intentId) {
        const intentFile = await resolveResourcePathAsync(
          workPath,
          ".journal",
          `${rec.intentId}.json`,
        );
        const intentExists = await fs.stat(intentFile).catch((err) => {
          if (isEnoent(err)) return undefined;
          throw classify(err);
        });
        if (intentExists?.isFile()) {
          const result = await replayProtectedWorkIntents(workPath, lock);
          if (result.conflicts.length) throw mergeConflict(rec);
        }
      }
      const keptPath = await resolveResourcePathAsync(
        workPath,
        "chapters",
        `${rec.keptChapterId}.md`,
      );
      const keptRaw = await readTextIfExists(keptPath);
      if (!rec.keptAfterHash || keptRaw === undefined || sha256(keptRaw) !== rec.keptAfterHash) {
        throw new AppError(
          "storage.conflict",
          "合章主提交尚未落盘，为防正文丢失已拒绝继续收尾；请在存储健康中执行「从备份回滚」",
          { backupDir: safeBackup },
        );
      }
      await verifyMergeFiles(workPath, rec);
      rec.commitDone = true;
      await writePendingMerge(rec);
    }
    const bibleRaw = await readTextIfExists(path.join(safeBackup, NEXT_BIBLE_FILE));
    if (!bibleRaw) {
      throw new AppError(
        "storage.format_unsupported",
        "缺少预计算的设定集快照，建议改为从备份回滚",
        {
          backupDir: safeBackup,
        },
      );
    }
    if (snapshot !== bibleRaw) throw mergeConflict(rec);
    await executeMergePostCommit(workPath, rec, nextBible, lock, clock, hooks);
  });
}

export async function rollbackPendingMerge(
  workPath: string,
  backupDir: string,
  lock: LockService = defaultLockService,
  revision?: string,
): Promise<void> {
  const safeBackup = await resolveInsideAsync(workPath, path.relative(workPath, backupDir));
  return lock.write({ kind: "work", path: workPath }, async () => {
    const rec = await readPendingMerge(safeBackup);
    rec.backupDir = safeBackup;
    await verifyProtection(workPath, rec);
    const plan = await prepareRollback(workPath, rec);
    if (revision !== undefined && revision !== plan.preview.revision) throw mergeConflict(rec);
    try {
      await plan.restore(async () => {
        rec.rollbackStarted = true;
        await writePendingMerge(rec);
      });
    } finally {
      invalidateBibleCache(path.join(workPath, "bible"));
    }
    await listChapters(workPath);
    await fs.rm(path.join(safeBackup, NEXT_BIBLE_FILE), { force: true });
    await fs.rm(path.join(safeBackup, PENDING_FILE), { force: true });
  });
}
