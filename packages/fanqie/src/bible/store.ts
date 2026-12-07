import { randomUUID } from "node:crypto";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { commitIntent, makeIntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { auditBibleData, detectOpConflict, extractOpEvidence } from "./audit.js";
import {
  BIBLE_FILE_NAME,
  bibleFileSignature,
  getCachedBible,
  invalidateBibleCache,
  setCachedBible,
} from "./cache.js";
import { EMPTY_BIBLE, readBibleDocument, serializeBibleDocument, validateBible } from "./io.js";
import { BibleOpSchema } from "./schemas.js";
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

export function createBibleStore(
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
) {
  const dirOf = (workPath: string) => path.join(workPath, "bible");
  const fileOf = (workPath: string) => path.join(dirOf(workPath), BIBLE_FILE_NAME);

  async function read(workPath: string): Promise<Bible> {
    const dir = dirOf(workPath);
    const sig = await bibleFileSignature(dir);
    if (sig === undefined) return structuredClone(EMPTY_BIBLE);
    const cached = getCachedBible(dir, sig);
    if (cached) return cached;
    const loaded = await readBibleDocument(path.join(dir, BIBLE_FILE_NAME));
    if (!loaded) return structuredClone(EMPTY_BIBLE);
    const sigAfter = await bibleFileSignature(dir);
    return sigAfter === sig ? setCachedBible(dir, sig, loaded) : loaded;
  }

  async function readPendingCount(workPath: string): Promise<number> {
    const bible = await read(workPath);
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
