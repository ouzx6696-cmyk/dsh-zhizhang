import { randomUUID } from "node:crypto";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { auditBibleData, detectOpConflict, extractOpEvidence } from "./audit.js";
import {
  bibleDirSignature,
  getCachedBible,
  invalidateBibleCache,
  setCachedBible,
} from "./cache.js";
import { EMPTY_BIBLE, readBibleFile, serializeDataFile } from "./io.js";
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
  type BibleDataFile,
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

export function createBibleStore(lock: LockService, clock: Clock = systemClock) {
  const dirOf = (workPath: string) => path.join(workPath, "bible");

  async function read(workPath: string): Promise<Bible> {
    const dir = dirOf(workPath);
    const sig = await bibleDirSignature(dir);
    const cached = getCachedBible(dir, sig);
    if (cached) return cached;
    const [entities, states, threads, knowledge, chapters, rollups, hotState, style, pending] =
      await Promise.all([
        readBibleFile(path.join(dir, "entities.json"), EntitiesFileSchema, EMPTY_BIBLE.entities),
        readBibleFile(path.join(dir, "states.json"), StatesFileSchema, EMPTY_BIBLE.states),
        readBibleFile(path.join(dir, "threads.json"), ThreadsFileSchema, EMPTY_BIBLE.threads),
        readBibleFile(path.join(dir, "knowledge.json"), KnowledgeFileSchema, EMPTY_BIBLE.knowledge),
        readBibleFile(path.join(dir, "chapters.json"), ChaptersFileSchema, EMPTY_BIBLE.chapters),
        readBibleFile(path.join(dir, "rollups.json"), RollupsFileSchema, []),
        readBibleFile(
          path.join(dir, "hot-state.json"),
          (v, at) => (v === null ? undefined : BibleHotStateSchema(v, at)),
          undefined,
        ),
        readBibleFile(path.join(dir, "style.json"), StyleContractSchema, EMPTY_BIBLE.style),
        readBibleFile(path.join(dir, "pending.json"), PendingFileSchema, EMPTY_BIBLE.pending),
      ]);
    const loaded: Bible = {
      entities,
      states,
      threads,
      knowledge,
      chapters,
      rollups,
      ...(hotState ? { hotState } : {}),
      style,
      pending,
    };
    const sigAfter = await bibleDirSignature(dir);
    if (sigAfter === sig) {
      return setCachedBible(dir, sig, loaded);
    }
    return loaded;
  }

  /** 写操作专用：从只读快照深拷贝一份可变副本，确保绝不污染共享冻结缓存。 */
  async function readMutable(workPath: string): Promise<Bible> {
    return structuredClone(await read(workPath));
  }

  async function saveIntent(
    workPath: string,
    dir: string,
    id: string,
    writes: IntentWrite[],
    meta: Record<string, string>,
  ): Promise<void> {
    const uniqueId = `${id}-${randomUUID().slice(0, 6)}`;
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
      const dir = dirOf(workPath);
      const writes = [
        await makeIntentWrite(
          path.join(dir, "pending.json"),
          JSON.stringify(bible.pending, null, 2),
        ),
      ];
      await saveIntent(workPath, dir, `bible-propose-${baseTs}`, writes, {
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

      const dir = dirOf(workPath);
      const writes: IntentWrite[] = [];

      if (decision !== "reject") {
        const op =
          typeof decision === "object" ? BibleOpSchema(decision.edit, "decision.edit") : item.op;
        const conflictNow = detectOpConflict(bible, op, item.settlement);
        const conflict =
          typeof decision === "object" ? conflictNow : (conflictNow ?? item.conflictsWith);
        if (conflict && !opts?.overrideConflict) {
          if (item.conflictsWith !== conflict) {
            item.conflictsWith = conflict;
            await saveIntent(
              workPath,
              dir,
              `bible-conflict-${id}-${clock.now()}`,
              [
                await makeIntentWrite(
                  path.join(dir, "pending.json"),
                  JSON.stringify(bible.pending, null, 2),
                ),
              ],
              { operation: "bible.decide.conflict", id },
            );
          }
          throw new AppError("storage.conflict", "该提案与现有设定冲突，需逐条裁决确认", {
            id,
            conflictsWith: conflict,
          });
        }
        const changedFile = applyBibleOp(bible, op, item.settlement);
        writes.push(
          await makeIntentWrite(path.join(dir, changedFile), serializeDataFile(bible, changedFile)),
        );
      }

      bible.pending = bible.pending.filter((p) => p.id !== id);
      writes.push(
        await makeIntentWrite(
          path.join(dir, "pending.json"),
          JSON.stringify(bible.pending, null, 2),
        ),
      );

      await saveIntent(workPath, dir, `bible-decide-${id}-${clock.now()}`, writes, {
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
      const changedFiles = new Set<BibleDataFile>();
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
          changedFiles.add(applyBibleOp(bible, item.op, item.settlement));
        }
        accepted.push(id);
      }
      const processed = new Set(accepted);
      bible.pending = bible.pending.filter((p) => !processed.has(p.id));
      const dir = dirOf(workPath);
      if (accepted.length > 0 || skipped.length > 0) {
        const writes = await Promise.all([
          ...[...changedFiles].map((file) =>
            makeIntentWrite(path.join(dir, file), serializeDataFile(bible, file)),
          ),
          makeIntentWrite(path.join(dir, "pending.json"), JSON.stringify(bible.pending, null, 2)),
        ]);
        await saveIntent(workPath, dir, `bible-decide-many-${clock.now()}`, writes, {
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
      const dir = dirOf(workPath);
      const writes = [
        await makeIntentWrite(
          path.join(dir, "entities.json"),
          JSON.stringify(bible.entities, null, 2),
        ),
      ];
      await saveIntent(workPath, dir, `bible-locks-${entityId}-${clock.now()}`, writes, {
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
      const dir = dirOf(workPath);
      const writes = [
        await makeIntentWrite(
          path.join(dir, "rollups.json"),
          JSON.stringify(bible.rollups ?? [], null, 2),
        ),
      ];
      await saveIntent(workPath, dir, `bible-rollup-${next.id}-${clock.now()}`, writes, {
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
    const validated: Bible = {
      entities: EntitiesFileSchema(nextBible.entities, "bible.entities"),
      states: StatesFileSchema(nextBible.states, "bible.states"),
      threads: ThreadsFileSchema(nextBible.threads, "bible.threads"),
      knowledge: KnowledgeFileSchema(nextBible.knowledge, "bible.knowledge"),
      chapters: ChaptersFileSchema(nextBible.chapters, "bible.chapters"),
      rollups: RollupsFileSchema(nextBible.rollups ?? [], "bible.rollups"),
      ...(nextBible.hotState
        ? { hotState: BibleHotStateSchema(nextBible.hotState, "bible.hotState") }
        : {}),
      style: StyleContractSchema(nextBible.style, "bible.style"),
      pending: PendingFileSchema(nextBible.pending, "bible.pending"),
    };
    return lock.write({ kind: "work", path: workPath }, async () => {
      const dir = dirOf(workPath);
      const pairs: ReadonlyArray<readonly [string, unknown]> = [
        ["entities.json", validated.entities],
        ["states.json", validated.states],
        ["threads.json", validated.threads],
        ["knowledge.json", validated.knowledge],
        ["chapters.json", validated.chapters],
        ["rollups.json", validated.rollups ?? []],
        ["hot-state.json", validated.hotState ?? null],
        ["style.json", validated.style],
        ["pending.json", validated.pending],
      ];
      const writes = await Promise.all(
        pairs.map(([file, data]) =>
          makeIntentWrite(path.join(dir, file), JSON.stringify(data, null, 2)),
        ),
      );
      await saveIntent(workPath, dir, `bible-replace-${clock.now()}`, writes, meta);
    });
  }

  return {
    read,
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
