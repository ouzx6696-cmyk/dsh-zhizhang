import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent, sha256 } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import type { Parser } from "@zhizhang/core/schema";
import { auditBibleData, detectOpConflict, extractOpEvidence } from "./audit.js";
import {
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

interface CachedBible {
  signature: string;
  bible: Bible;
}

const BIBLE_FILES = [
  "entities.json",
  "states.json",
  "threads.json",
  "knowledge.json",
  "chapters.json",
  "rollups.json",
  "style.json",
  "pending.json",
] as const;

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

async function bibleDirSignature(dir: string): Promise<string> {
  const files = [...BIBLE_FILES, "index.json"];
  const stats = await Promise.all(
    files.map(async (name) => {
      const st = await fs.stat(path.join(dir, name)).catch(() => undefined);
      return st ? `${st.mtimeMs}:${st.ctimeMs}:${st.size}` : "0:0:0";
    }),
  );
  return stats.join("|");
}

function cloneBible(bible: Bible): Bible {
  return structuredClone(bible);
}

function buildIndexJson(bible: Bible): string {
  const hashes = {
    entities: sha256(JSON.stringify(bible.entities)),
    states: sha256(JSON.stringify(bible.states)),
    threads: sha256(JSON.stringify(bible.threads)),
    knowledge: sha256(JSON.stringify(bible.knowledge)),
    chapters: sha256(JSON.stringify(bible.chapters)),
    rollups: sha256(JSON.stringify(bible.rollups ?? [])),
    style: sha256(JSON.stringify(bible.style)),
    pending: sha256(JSON.stringify(bible.pending)),
  };
  return JSON.stringify({ format: FORMAT_VERSION, hashes }, null, 2);
}

function serializeDataFile(bible: Bible, file: BibleDataFile): string {
  if (file === "entities.json") return JSON.stringify(bible.entities, null, 2);
  if (file === "states.json") return JSON.stringify(bible.states, null, 2);
  if (file === "threads.json") return JSON.stringify(bible.threads, null, 2);
  if (file === "knowledge.json") return JSON.stringify(bible.knowledge, null, 2);
  if (file === "rollups.json") return JSON.stringify(bible.rollups ?? [], null, 2);
  return JSON.stringify(bible.chapters, null, 2);
}

export function createBibleStore(lock: LockService, clock: Clock = systemClock) {
  const dirOf = (workPath: string) => path.join(workPath, "bible");
  const cache = new Map<string, CachedBible>();

  async function read(workPath: string): Promise<Bible> {
    const dir = dirOf(workPath);
    const sig = await bibleDirSignature(dir);
    const cached = cache.get(dir);
    if (cached && cached.signature === sig) {
      return cloneBible(cached.bible);
    }
    const [entities, states, threads, knowledge, chapters, rollups, style, pending] =
      await Promise.all([
        readBibleFile(path.join(dir, "entities.json"), EntitiesFileSchema, EMPTY_BIBLE.entities),
        readBibleFile(path.join(dir, "states.json"), StatesFileSchema, EMPTY_BIBLE.states),
        readBibleFile(path.join(dir, "threads.json"), ThreadsFileSchema, EMPTY_BIBLE.threads),
        readBibleFile(path.join(dir, "knowledge.json"), KnowledgeFileSchema, EMPTY_BIBLE.knowledge),
        readBibleFile(path.join(dir, "chapters.json"), ChaptersFileSchema, EMPTY_BIBLE.chapters),
        readBibleFile(path.join(dir, "rollups.json"), RollupsFileSchema, []),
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
      style,
      pending,
    };
    cache.set(dir, { signature: sig, bible: cloneBible(loaded) });
    return cloneBible(loaded);
  }

  async function propose(
    workPath: string,
    ops: BibleOp[],
    from: Provenance,
    metaList?: ProposeOpMeta[],
  ): Promise<PendingItem[]> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await read(workPath);
      const baseTs = clock.now();
      const nonce = randomUUID().slice(0, 6);
      const added: PendingItem[] = ops.map((op, i) => {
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
      const writes = await Promise.all([
        makeIntentWrite(path.join(dir, "pending.json"), JSON.stringify(bible.pending, null, 2)),
        makeIntentWrite(path.join(dir, "index.json"), buildIndexJson(bible)),
      ]);
      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `bible-propose-${baseTs}`,
          writes,
          meta: { operation: "bible.propose", count: String(added.length) },
        },
        lock,
        { kind: "work", path: workPath },
      );
      cache.delete(dir);
      return added;
    });
  }

  async function decide(
    workPath: string,
    id: string,
    decision: "accept" | "reject" | { edit: BibleOp },
  ): Promise<void> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await read(workPath);
      const item = bible.pending.find((p) => p.id === id);
      if (!item) throw new AppError("input.not_found", `Pending item not found: ${id}`, { id });

      const dir = dirOf(workPath);
      const writes: IntentWrite[] = [];

      if (decision !== "reject") {
        const op = typeof decision === "object" ? decision.edit : item.op;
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
        await makeIntentWrite(path.join(dir, "index.json"), buildIndexJson(bible)),
      );

      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `bible-decide-${id}-${clock.now()}`,
          writes,
          meta: {
            operation: "bible.decide",
            pendingId: id,
            decision: typeof decision === "string" ? decision : "edit",
          },
        },
        lock,
        { kind: "work", path: workPath },
      );
      cache.delete(dir);
    });
  }

  async function updateEntityLocks(
    workPath: string,
    entityId: string,
    locked: string[],
  ): Promise<Bible["entities"][number]> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await read(workPath);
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
      const writes = await Promise.all([
        makeIntentWrite(path.join(dir, "entities.json"), JSON.stringify(bible.entities, null, 2)),
        makeIntentWrite(path.join(dir, "index.json"), buildIndexJson(bible)),
      ]);
      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `bible-locks-${entityId}-${clock.now()}`,
          writes,
          meta: { operation: "bible.updateEntityLocks", entityId },
        },
        lock,
        { kind: "work", path: workPath },
      );
      cache.delete(dir);
      return updated;
    });
  }

  async function upsertRollup(
    workPath: string,
    rollup: Omit<MemoryRollup, "provenance"> & { provenance?: Provenance },
  ): Promise<MemoryRollup> {
    return lock.write({ kind: "work", path: workPath }, async () => {
      const bible = await read(workPath);
      const next: MemoryRollup = {
        ...rollup,
        provenance: rollup.provenance ?? { source: "author", at: clock.iso() },
      };
      applyBibleOp(bible, { type: "rollup.upsert", rollup: next });
      const dir = dirOf(workPath);
      const writes = await Promise.all([
        makeIntentWrite(
          path.join(dir, "rollups.json"),
          JSON.stringify(bible.rollups ?? [], null, 2),
        ),
        makeIntentWrite(path.join(dir, "index.json"), buildIndexJson(bible)),
      ]);
      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `bible-rollup-${next.id}-${clock.now()}`,
          writes,
          meta: { operation: "bible.upsertRollup", rollupId: next.id },
        },
        lock,
        { kind: "work", path: workPath },
      );
      cache.delete(dir);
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
        makeIntentWrite(path.join(dir, "style.json"), JSON.stringify(validated.style, null, 2)),
        makeIntentWrite(path.join(dir, "pending.json"), JSON.stringify(validated.pending, null, 2)),
        makeIntentWrite(path.join(dir, "index.json"), buildIndexJson(validated)),
      ]);
      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `bible-replace-${clock.now()}`,
          writes,
          meta,
        },
        lock,
        { kind: "work", path: workPath },
      );
      cache.delete(dir);
    });
  }

  return {
    read,
    asOf: asOfBible,
    match: matchBibleEntities,
    expandRelated: expandRelatedHits,
    propose,
    decide,
    updateEntityLocks,
    upsertRollup,
    replace,
    audit: auditBibleData,
  };
}
