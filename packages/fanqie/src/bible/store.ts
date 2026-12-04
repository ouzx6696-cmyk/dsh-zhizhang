import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import type { Parser } from "@zhizhang/core/schema";
import { auditBibleData, detectOpConflict, extractOpEvidence } from "./audit.js";
import {
  bibleDirSignature,
  getCachedBible,
  invalidateBibleCache,
  setCachedBible,
} from "./cache.js";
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

const EMPTY_BIBLE: Bible = {
  entities: [],
  states: [],
  threads: [],
  knowledge: [],
  chapters: [],
  rollups: [],
  style: { contract: "", rules: [], voiceSamples: [] },
  pending: [],
};

export interface ProposeOpMeta {
  evidence?: Evidence;
  located?: boolean;
  settlement?: SettlementKind;
}

async function readBibleFile<T>(file: string, parser: Parser<T>, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return parser(parsed, file);
  } catch (err) {
    if (isEnoent(err)) return structuredClone(fallback);
    throw new AppError("storage.format_unsupported", `Invalid bible file: ${file}`, { file });
  }
}

function serializeDataFile(bible: Bible, file: BibleDataFile): string {
  if (file === "entities.json") return JSON.stringify(bible.entities, null, 2);
  if (file === "states.json") return JSON.stringify(bible.states, null, 2);
  if (file === "threads.json") return JSON.stringify(bible.threads, null, 2);
  if (file === "knowledge.json") return JSON.stringify(bible.knowledge, null, 2);
  if (file === "rollups.json") return JSON.stringify(bible.rollups ?? [], null, 2);
  if (file === "hot-state.json") return JSON.stringify(bible.hotState ?? null, null, 2);
  if (file === "style.json") return JSON.stringify(bible.style, null, 2);
  return JSON.stringify(bible.chapters, null, 2);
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
        const conflictsWith = detectOpConflict(bible, op);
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
  ): Promise<{ applied: number }> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return { applied: 0 };
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await readMutable(workPath);
      const byId = new Map(bible.pending.map((item) => [item.id, item]));
      const changedFiles = new Set<BibleDataFile>();
      for (const id of uniqueIds) {
        const item = byId.get(id);
        if (!item) throw new AppError("input.not_found", `Pending item not found: ${id}`, { id });
        if (decision === "accept") {
          changedFiles.add(applyBibleOp(bible, item.op, item.settlement));
        }
      }
      const processed = new Set(uniqueIds);
      bible.pending = bible.pending.filter((p) => !processed.has(p.id));
      const dir = dirOf(workPath);
      const writes = await Promise.all([
        ...[...changedFiles].map((file) =>
          makeIntentWrite(path.join(dir, file), serializeDataFile(bible, file)),
        ),
        makeIntentWrite(path.join(dir, "pending.json"), JSON.stringify(bible.pending, null, 2)),
      ]);
      await saveIntent(workPath, dir, `bible-decide-many-${clock.now()}`, writes, {
        operation: "bible.decideMany",
        count: String(uniqueIds.length),
        decision,
      });
      return { applied: uniqueIds.length };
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
      const writes = await Promise.all([
        makeIntentWrite(
          path.join(dir, "entities.json"),
          JSON.stringify(validated.entities, null, 2),
        ),
        makeIntentWrite(path.join(dir, "states.json"), JSON.stringify(validated.states, null, 2)),
        makeIntentWrite(path.join(dir, "threads.json"), JSON.stringify(validated.threads, null, 2)),
        makeIntentWrite(
          path.join(dir, "knowledge.json"),
          JSON.stringify(validated.knowledge, null, 2),
        ),
        makeIntentWrite(
          path.join(dir, "chapters.json"),
          JSON.stringify(validated.chapters, null, 2),
        ),
        makeIntentWrite(
          path.join(dir, "rollups.json"),
          JSON.stringify(validated.rollups ?? [], null, 2),
        ),
        makeIntentWrite(
          path.join(dir, "hot-state.json"),
          JSON.stringify(validated.hotState ?? null, null, 2),
        ),
        makeIntentWrite(path.join(dir, "style.json"), JSON.stringify(validated.style, null, 2)),
        makeIntentWrite(path.join(dir, "pending.json"), JSON.stringify(validated.pending, null, 2)),
      ]);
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
