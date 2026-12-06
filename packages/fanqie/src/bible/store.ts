import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, normalizePathKey, retryFsOp } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { auditBibleData, detectOpConflict, extractOpEvidence } from "./audit.js";
import {
  BIBLE_FILE_NAME,
  bibleFileSignature,
  getCachedBible,
  invalidateBibleCache,
  LEGACY_BIBLE_FILES,
  setCachedBible,
} from "./cache.js";
import {
  EMPTY_BIBLE,
  readBibleDocument,
  readLegacyBibleFile,
  serializeBibleDocument,
  validateBible,
} from "./io.js";
import {
  BibleHotStateSchema,
  BibleOpSchema,
  ChaptersFileSchema,
  EntitiesFileSchema,
  KnowledgeFileSchema,
  PendingFileSchema,
  RollupsFileSchema,
  StatesFileSchema,
  StyleContractSchema,
  ThreadsFileSchema,
} from "./schemas.js";
import type {
  Bible,
  BibleOp,
  Evidence,
  MemoryRollup,
  PendingItem,
  Provenance,
  SettlementKind,
} from "./types.js";
import {
  applyBibleOp,
  asOfBible,
  expandRelatedHits,
  matchBibleEntities,
  mergeUniqueStrings,
} from "./view.js";

export interface ProposeOpMeta {
  evidence?: Evidence;
  located?: boolean;
  settlement?: SettlementKind;
}

export interface DecideOptions {
  overrideConflict?: boolean;
}

export interface DecideManyResult {
  applied: number;
  accepted: string[];
  skipped: Array<{ id: string; conflictsWith: string }>;
}

export interface ReadBibleOptions {
  readonly?: boolean;
}

const bibleMigrationInFlight = new Map<string, Promise<Bible | undefined>>();

function isReadonlyFsError(err: unknown): boolean {
  const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
  return code === "EACCES" || code === "EROFS" || code === "EPERM";
}

async function readLegacyNineFiles(dir: string): Promise<Bible | undefined> {
  const [entities, states, threads, knowledge, chapters, rollups, hotState, style, pending] =
    await Promise.all([
      readLegacyBibleFile(
        path.join(dir, "entities.json"),
        EntitiesFileSchema,
        EMPTY_BIBLE.entities,
      ),
      readLegacyBibleFile(path.join(dir, "states.json"), StatesFileSchema, EMPTY_BIBLE.states),
      readLegacyBibleFile(path.join(dir, "threads.json"), ThreadsFileSchema, EMPTY_BIBLE.threads),
      readLegacyBibleFile(
        path.join(dir, "knowledge.json"),
        KnowledgeFileSchema,
        EMPTY_BIBLE.knowledge,
      ),
      readLegacyBibleFile(
        path.join(dir, "chapters.json"),
        ChaptersFileSchema,
        EMPTY_BIBLE.chapters,
      ),
      readLegacyBibleFile(path.join(dir, "rollups.json"), RollupsFileSchema, []),
      readLegacyBibleFile(
        path.join(dir, "hot-state.json"),
        (v, at) => (v === null ? undefined : BibleHotStateSchema(v, at)),
        undefined,
      ),
      readLegacyBibleFile(path.join(dir, "style.json"), StyleContractSchema, EMPTY_BIBLE.style),
      readLegacyBibleFile(path.join(dir, "pending.json"), PendingFileSchema, EMPTY_BIBLE.pending),
    ]);

  const anyLegacy =
    entities.exists ||
    states.exists ||
    threads.exists ||
    knowledge.exists ||
    chapters.exists ||
    rollups.exists ||
    hotState.exists ||
    style.exists ||
    pending.exists;
  if (!anyLegacy) return undefined;

  return {
    entities: entities.value,
    states: states.value,
    threads: threads.value,
    knowledge: knowledge.value,
    chapters: chapters.value,
    rollups: rollups.value,
    ...(hotState.value ? { hotState: hotState.value } : {}),
    style: style.value,
    pending: pending.value,
  };
}

async function migrateLegacyNineFiles(
  workPath: string,
  dir: string,
  lock: LockService,
): Promise<Bible | undefined> {
  const key = normalizePathKey(dir);
  const existing = bibleMigrationInFlight.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      return await lock.write({ kind: "work", path: workPath }, async () => {
        // 进锁后先复查 bible.json，避免并发调用重复迁移或用残片覆盖已完成迁移
        const targetFile = path.join(dir, BIBLE_FILE_NAME);
        const already = await readBibleDocument(targetFile);
        if (already) return already;

        const migrated = await readLegacyNineFiles(dir);
        if (!migrated) return undefined;

        await atomicWrite(targetFile, serializeBibleDocument(migrated));
        const archiveDir = path.join(dir, ".legacy-v4");
        await fs.mkdir(archiveDir, { recursive: true }).catch(() => undefined);
        await Promise.all(
          LEGACY_BIBLE_FILES.map((name) =>
            retryFsOp(() => fs.rename(path.join(dir, name), path.join(archiveDir, name))).catch(
              () => undefined,
            ),
          ),
        );
        return migrated;
      });
    } catch (err) {
      if (isReadonlyFsError(err)) {
        return readLegacyNineFiles(dir);
      }
      throw err;
    } finally {
      bibleMigrationInFlight.delete(key);
    }
  })();

  bibleMigrationInFlight.set(key, task);
  return task;
}

export function createBibleStore(
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
) {
  const dirOf = (workPath: string) => path.join(workPath, "bible");
  const fileOf = (workPath: string) => path.join(dirOf(workPath), BIBLE_FILE_NAME);

  async function read(workPath: string, options?: ReadBibleOptions): Promise<Bible> {
    const dir = dirOf(workPath);
    const sig = await bibleFileSignature(dir);
    if (sig !== undefined) {
      const cached = getCachedBible(dir, sig);
      if (cached) return cached;
      const loaded = await readBibleDocument(path.join(dir, BIBLE_FILE_NAME));
      if (loaded) {
        const sigAfter = await bibleFileSignature(dir);
        return sigAfter === sig ? setCachedBible(dir, sig, loaded) : loaded;
      }
    }

    if (options?.readonly) {
      const inMemory = await readLegacyNineFiles(dir);
      return inMemory ?? structuredClone(EMPTY_BIBLE);
    }

    const migrated = await migrateLegacyNineFiles(workPath, dir, lock);
    if (migrated) {
      const newSig = await bibleFileSignature(dir);
      return newSig ? setCachedBible(dir, newSig, migrated) : migrated;
    }
    return structuredClone(EMPTY_BIBLE);
  }

  async function readPendingCount(workPath: string, options?: ReadBibleOptions): Promise<number> {
    const bible = await read(workPath, options);
    return bible.pending.length;
  }

  /** 写操作专用：从只读快照深拷贝一份可变副本，确保绝不污染共享冻结缓存。 */
  async function readMutable(workPath: string): Promise<Bible> {
    return structuredClone(await read(workPath));
  }

  async function saveBible(
    workPath: string,
    bible: Bible,
    id: string,
    meta: Record<string, string>,
  ): Promise<void> {
    const dir = dirOf(workPath);
    const uniqueId = `${id}-${randomUUID().slice(0, 6)}`;
    const writes = [await makeIntentWrite(fileOf(workPath), serializeBibleDocument(bible))];
    await commitIntent(
      path.join(workPath, ".journal"),
      { format: FORMAT_VERSION, id: uniqueId, writes, meta },
      lock,
      { kind: "work", path: workPath },
    );
    invalidateBibleCache(dir);
  }

  async function propose(
    workPath: string,
    ops: BibleOp[],
    from: Provenance,
    metaList?: ProposeOpMeta[],
  ): Promise<PendingItem[]> {
    const validatedOps = ops.map((op, i) => BibleOpSchema(op, `ops[${i}]`));
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const baseTs = clock.now();
      const nonce = randomUUID().slice(0, 6);
      const added: PendingItem[] = validatedOps.map((op, i) => {
        const meta = metaList?.[i];
        const evidence = meta?.evidence ?? extractOpEvidence(op);
        const located = meta?.located ?? evidence?.located ?? true;
        const conflictsWith = detectOpConflict(bible, op, meta?.settlement);
        const item: PendingItem = {
          id: `pend-${baseTs}-${i}-${nonce}`,
          op,
          run: from.run,
          located,
        };
        if (evidence) item.evidence = evidence;
        if (conflictsWith) item.conflictsWith = conflictsWith;
        if (meta?.settlement) item.settlement = meta.settlement;
        return item;
      });
      bible.pending = [...bible.pending, ...added];
      await saveBible(workPath, bible, `bible-propose-${baseTs}`, {
        operation: "bible.propose",
        count: String(added.length),
      });
      return added;
    });
  }

  async function decide(
    workPath: string,
    id: string,
    decision: "accept" | "reject" | { edit: BibleOp },
    opts?: DecideOptions,
  ): Promise<void> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const item = bible.pending.find((p) => p.id === id);
      if (!item) throw new AppError("input.not_found", `Pending item not found: ${id}`, { id });

      if (decision !== "reject") {
        const op =
          typeof decision === "object" ? BibleOpSchema(decision.edit, "decision.edit") : item.op;
        const conflictNow = detectOpConflict(bible, op, item.settlement);
        const conflict =
          typeof decision === "object" ? conflictNow : (conflictNow ?? item.conflictsWith);
        if (conflict && !opts?.overrideConflict) {
          if (item.conflictsWith !== conflict) {
            item.conflictsWith = conflict;
            await saveBible(workPath, bible, `bible-conflict-${id}-${clock.now()}`, {
              operation: "bible.decide.conflict",
              id,
            });
          }
          throw new AppError("storage.conflict", "该提案与现有设定冲突，需逐条裁决确认", {
            id,
            conflictsWith: conflict,
          });
        }
        applyBibleOp(bible, op, item.settlement);
      }

      bible.pending = bible.pending.filter((p) => p.id !== id);
      await saveBible(workPath, bible, `bible-decide-${id}-${clock.now()}`, {
        operation: "bible.decide",
        pendingId: id,
        decision: typeof decision === "string" ? decision : "edit",
      });
    });
  }

  async function decideMany(
    workPath: string,
    ids: readonly string[],
    decision: "accept" | "reject",
    opts?: DecideOptions,
  ): Promise<DecideManyResult> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return { applied: 0, accepted: [], skipped: [] };
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const byId = new Map(bible.pending.map((item) => [item.id, item]));
      const accepted: string[] = [];
      const skipped: Array<{ id: string; conflictsWith: string }> = [];
      for (const id of uniqueIds) {
        const item = byId.get(id);
        if (!item) throw new AppError("input.not_found", `Pending item not found: ${id}`, { id });
        if (decision === "accept") {
          const conflictNow = detectOpConflict(bible, item.op, item.settlement);
          const conflict = conflictNow ?? item.conflictsWith;
          if (conflict && !opts?.overrideConflict) {
            item.conflictsWith = conflict;
            skipped.push({ id, conflictsWith: conflict });
            continue;
          }
          applyBibleOp(bible, item.op, item.settlement);
        }
        accepted.push(id);
      }
      const processed = new Set(accepted);
      bible.pending = bible.pending.filter((p) => !processed.has(p.id));
      if (accepted.length > 0 || skipped.length > 0) {
        await saveBible(workPath, bible, `bible-decide-many-${clock.now()}`, {
          operation: "bible.decideMany",
          count: String(accepted.length),
          skipped: String(skipped.length),
          decision,
        });
      }
      return { applied: accepted.length, accepted, skipped };
    });
  }

  async function updateEntityLocks(
    workPath: string,
    entityId: string,
    locked: string[],
  ): Promise<Bible["entities"][number]> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const idx = bible.entities.findIndex((e) => e.id === entityId);
      if (idx === -1) {
        throw new AppError("input.not_found", `Entity not found: ${entityId}`, { entityId });
      }
      const cleaned = mergeUniqueStrings([], locked);
      const updated = {
        ...bible.entities[idx],
        locked: cleaned,
        provenance: { source: "author" as const, at: clock.iso() },
      };
      bible.entities[idx] = updated;
      await saveBible(workPath, bible, `bible-locks-${entityId}-${clock.now()}`, {
        operation: "bible.updateEntityLocks",
        entityId,
      });
      return updated;
    });
  }

  async function upsertRollup(
    workPath: string,
    rollup: Omit<MemoryRollup, "provenance"> & { provenance?: Provenance },
  ): Promise<MemoryRollup> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const next: MemoryRollup = {
        ...rollup,
        provenance: rollup.provenance ?? { source: "author", at: clock.iso() },
      };
      applyBibleOp(bible, { type: "rollup.upsert", rollup: next });
      await saveBible(workPath, bible, `bible-rollup-${next.id}-${clock.now()}`, {
        operation: "bible.upsertRollup",
        rollupId: next.id,
      });
      return next;
    });
  }

  async function replace(
    workPath: string,
    nextBible: Bible,
    meta: Record<string, string> = { operation: "bible.replace" },
  ): Promise<void> {
    const validated = validateBible(nextBible, "bible");
    return lock.write({ kind: "work", path: workPath }, async () => {
      await saveBible(workPath, validated, `bible-replace-${clock.now()}`, meta);
    });
  }

  return {
    read,
    readPendingCount,
    asOf: asOfBible,
    match: matchBibleEntities,
    expandRelated: expandRelatedHits,
    propose,
    decide,
    decideMany,
    updateEntityLocks,
    upsertRollup,
    replace,
    audit: auditBibleData,
  };
}
