import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import {
  createBibleStore,
  type DecideManyResult,
  type DecideOptions,
  type ReadBibleOptions,
} from "../bible/store.js";
import {
  traceEntityTimeline,
  type EntityTimelineResult,
  type TraceEntityOptions,
} from "../bible/trace.js";
import type {
  AuditFinding,
  Bible,
  BibleOp,
  BibleView,
  Entity,
  MemoryRollup,
  PendingItem,
  Provenance,
} from "../bible/types.js";

export async function readBible(
  workPath: string,
  lock: LockService = defaultLockService,
  options?: ReadBibleOptions,
): Promise<Bible> {
  return createBibleStore(lock).read(workPath, options);
}

export async function viewBibleAt(
  workPath: string,
  position: number,
  lock: LockService = defaultLockService,
  options?: ReadBibleOptions,
): Promise<BibleView> {
  const store = createBibleStore(lock);
  const bible = await store.read(workPath, options);
  return store.asOf(bible, position);
}

export async function proposeBibleOps(
  workPath: string,
  ops: BibleOp[],
  from: Provenance,
  lock: LockService = defaultLockService,
): Promise<PendingItem[]> {
  return createBibleStore(lock).propose(workPath, ops, from);
}

export async function decideBiblePending(
  workPath: string,
  id: string,
  decision: "accept" | "reject" | { edit: BibleOp },
  lock: LockService = defaultLockService,
  opts?: DecideOptions,
): Promise<void> {
  return createBibleStore(lock).decide(workPath, id, decision, opts);
}

export async function decideManyBiblePending(
  workPath: string,
  ids: readonly string[],
  decision: "accept" | "reject",
  lock: LockService = defaultLockService,
  opts?: DecideOptions,
): Promise<DecideManyResult> {
  return createBibleStore(lock).decideMany(workPath, ids, decision, opts);
}

export async function updateEntityLockedRules(
  workPath: string,
  entityId: string,
  locked: string[],
  lock: LockService = defaultLockService,
): Promise<Entity> {
  return createBibleStore(lock).updateEntityLocks(workPath, entityId, locked);
}

export async function upsertMemoryRollup(
  workPath: string,
  rollup: Omit<MemoryRollup, "provenance"> & { provenance?: Provenance },
  lock: LockService = defaultLockService,
): Promise<MemoryRollup> {
  return createBibleStore(lock).upsertRollup(workPath, rollup);
}

export async function auditBible(
  workPath: string,
  upTo: number,
  lock: LockService = defaultLockService,
  options?: ReadBibleOptions,
): Promise<AuditFinding[]> {
  const store = createBibleStore(lock);
  const bible = await store.read(workPath, options);
  return store.audit(bible, upTo);
}

export async function traceBibleEntity(
  workPath: string,
  query: string,
  options?: TraceEntityOptions,
  lock: LockService = defaultLockService,
): Promise<EntityTimelineResult> {
  return traceEntityTimeline(workPath, query, options, lock);
}
