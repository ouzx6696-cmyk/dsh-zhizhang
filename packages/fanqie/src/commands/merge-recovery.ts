import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isEnoent,
  readTextIfExists,
  resolveInsideAsync,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { removeChapterIndexEntries } from "@zhizhang/core/index-db";
import { replayIntents } from "@zhizhang/core/journal";
import { createLockService, type LockService } from "@zhizhang/core/lock";
import { arr, bool, isRecord, obj, opt, str } from "@zhizhang/core/schema";
import { invalidateBibleCache } from "../bible/cache.js";
import {
  BibleHotStateSchema,
  ChaptersFileSchema,
  EntitiesFileSchema,
  KnowledgeFileSchema,
  PendingFileSchema,
  RollupsFileSchema,
  StatesFileSchema,
  StyleContractSchema,
  ThreadsFileSchema,
} from "../bible/schemas.js";
import { createBibleStore } from "../bible/store.js";
import type { Bible } from "../bible/types.js";
import { listChapters } from "./chapter.js";
import { copyDirIfExists, remapCandidateDirs } from "./merge-artifacts.js";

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
  const completed = new Set(record.completedSteps);
  for (const step of ALL_MERGE_STEPS) {
    if (completed.has(step)) continue;
    try {
      await hooks?.beforeStep?.(step);
      if (step === "remove_obsolete") {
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
        await remapCandidateDirs(workPath, record.backupDir, record.removedIds, record.renumbered);
      } else {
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
    throw err;
  }
  const out: PendingMergeSummary[] = [];
  for (const name of entries) {
    if (!name.startsWith("merge-")) continue;
    const backupDir = path.join(historyDir, name);
    const raw = await readTextIfExists(path.join(backupDir, PENDING_FILE));
    if (raw === undefined) continue;
    try {
      const rec = PendingMergeSchema(JSON.parse(raw), PENDING_FILE);
      const done = new Set(rec.completedSteps);
      out.push({
        workPath,
        backupDir,
        keptChapterId: rec.keptChapterId,
        completedSteps: rec.completedSteps,
        remainingSteps: ALL_MERGE_STEPS.filter((s) => !done.has(s)),
        createdAt: rec.createdAt,
      });
    } catch {
      // 忽略损坏的旧标记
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
  if (!isRecord(parsed)) {
    throw new AppError(
      "storage.format_unsupported",
      "预计算设定集快照格式无效，建议改为从备份回滚",
    );
  }
  return {
    entities: EntitiesFileSchema(parsed.entities, "bible.entities"),
    states: StatesFileSchema(parsed.states, "bible.states"),
    threads: ThreadsFileSchema(parsed.threads, "bible.threads"),
    knowledge: KnowledgeFileSchema(parsed.knowledge, "bible.knowledge"),
    chapters: ChaptersFileSchema(parsed.chapters, "bible.chapters"),
    rollups: RollupsFileSchema(parsed.rollups ?? [], "bible.rollups"),
    ...(parsed.hotState
      ? { hotState: BibleHotStateSchema(parsed.hotState, "bible.hotState") }
      : {}),
    style: StyleContractSchema(parsed.style, "bible.style"),
    pending: PendingFileSchema(parsed.pending, "bible.pending"),
  };
}

export async function resumePendingMerge(
  workPath: string,
  backupDir: string,
  lock: LockService = createLockService(systemClock),
  clock: Clock = systemClock,
  hooks?: MergePostCommitHooks,
): Promise<void> {
  const safeBackup = await resolveInsideAsync(workPath, path.relative(workPath, backupDir));
  return lock.write({ kind: "work", path: workPath }, async () => {
    const rec = await readPendingMerge(safeBackup);
    if (rec.commitDone === false) {
      const journalDir = path.join(workPath, ".journal");
      if (rec.intentId) {
        const intentFile = await resolveResourcePathAsync(
          workPath,
          ".journal",
          `${rec.intentId}.json`,
        );
        const intentExists = await fs.stat(intentFile).catch(() => undefined);
        if (intentExists?.isFile()) {
          await replayIntents(journalDir, {
            allowedRoots: [workPath],
            lock,
            resource: { kind: "work", path: workPath },
          });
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
    const nextBible = parseSavedBible(bibleRaw);
    await executeMergePostCommit(workPath, rec, nextBible, lock, clock, hooks);
  });
}

export async function rollbackPendingMerge(
  workPath: string,
  backupDir: string,
  lock: LockService = createLockService(systemClock),
): Promise<void> {
  const safeBackup = await resolveInsideAsync(workPath, path.relative(workPath, backupDir));
  return lock.write({ kind: "work", path: workPath }, async () => {
    const rec = await readPendingMerge(safeBackup);
    const backedSet = new Set(rec.backedUpIds);

    // 0. 清理可能残留的未完成合章意图日志，防止后续误重放
    if (rec.intentId) {
      const intentFile = await resolveResourcePathAsync(
        workPath,
        ".journal",
        `${rec.intentId}.json`,
      );
      await fs.rm(intentFile, { force: true });
    }

    // 1. 删除合章过程中新写出的目标章节（原备份中不存在的章号）
    for (const id of rec.writtenIds) {
      if (backedSet.has(id)) continue;
      const chPath = await resolveResourcePathAsync(workPath, "chapters", `${id}.md`);
      await fs.rm(chPath, { force: true });
      const candDir = await resolveResourcePathAsync(workPath, "candidates", id);
      await fs.rm(candDir, { recursive: true, force: true });
    }

    // 2. 清理残留的 .merge-tmp-* 候选临时目录
    const candidatesRoot = await resolveInsideAsync(workPath, "candidates");
    for (const entry of await fs.readdir(candidatesRoot).catch(() => [])) {
      if (entry.startsWith(".merge-tmp-")) {
        await fs.rm(path.join(candidatesRoot, entry), { recursive: true, force: true });
      }
    }

    // 3. 还原 chapters/、plan/、bible/、candidates/
    for (const name of await fs.readdir(path.join(safeBackup, "chapters")).catch(() => [])) {
      if (!name.endsWith(".md")) continue;
      const raw = await readTextIfExists(path.join(safeBackup, "chapters", name));
      if (raw !== undefined) {
        const dst = await resolveResourcePathAsync(workPath, "chapters", name);
        await atomicWrite(dst, raw);
      }
    }
    for (const name of await fs.readdir(path.join(safeBackup, "plan")).catch(() => [])) {
      if (!name.endsWith(".json")) continue;
      const raw = await readTextIfExists(path.join(safeBackup, "plan", name));
      if (raw !== undefined) {
        const dst = await resolveResourcePathAsync(workPath, "plan", name);
        await atomicWrite(dst, raw);
      }
    }
    const bibleDir = await resolveInsideAsync(workPath, "bible");
    for (const name of await fs.readdir(path.join(safeBackup, "bible")).catch(() => [])) {
      if (!name.endsWith(".json")) continue;
      const raw = await readTextIfExists(path.join(safeBackup, "bible", name));
      if (raw !== undefined) {
        const dst = await resolveResourcePathAsync(workPath, "bible", name);
        await atomicWrite(dst, raw);
      }
    }
    invalidateBibleCache(bibleDir);
    for (const id of rec.backedUpIds) {
      const srcCand = path.join(safeBackup, "candidates", id);
      const dstCand = await resolveResourcePathAsync(workPath, "candidates", id);
      await fs.rm(dstCand, { recursive: true, force: true });
      await copyDirIfExists(srcCand, dstCand);
    }

    // 4. 重建章节 SQLite 索引并清除 pending.json
    await listChapters(workPath);
    await fs.rm(path.join(safeBackup, PENDING_FILE), { force: true });
    await fs.rm(path.join(safeBackup, NEXT_BIBLE_FILE), { force: true });
  });
}
