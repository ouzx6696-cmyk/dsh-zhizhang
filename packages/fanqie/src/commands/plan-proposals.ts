import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, readJson, readTextIfExists, assertRevisionMatch } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { arr } from "@zhizhang/core/schema";
import { BIBLE_FILE_NAME, invalidateBibleCache } from "../bible/cache.js";
import { serializeBibleDocument } from "../bible/io.js";
import { createBibleStore } from "../bible/store.js";
import type { Entity, StateEntry } from "../bible/types.js";
import { mergeUniqueStrings } from "../bible/view.js";
import {
  ChapterOutlineSchema,
  type BookPlanResult,
  type ChapterOutlineItem,
} from "../domain/plan-schemas.js";
import { normalizeVolumes } from "../domain/plan.js";
import { WorkMetaSchema, type WorkScale } from "../storage/work.js";
import { inspectPlanProposal, assertPlanRevision, type PlanConfirmation } from "./plan-version.js";
export {
  inspectPlanProposal,
  proposalDirOf,
  stagePlanProposal,
  type StagedPlanInput,
} from "./plan-version.js";

export function mergeChapterOutlines(
  existing: readonly ChapterOutlineItem[],
  incoming: readonly ChapterOutlineItem[],
  defaults: { volume?: number; actId?: string } = {},
): ChapterOutlineItem[] {
  const map = new Map<number, ChapterOutlineItem>();
  for (const item of existing) map.set(item.position, item);
  for (const item of incoming) {
    const resolvedVolume = item.volume ?? defaults.volume;
    map.set(item.position, {
      ...map.get(item.position),
      ...item,
      ...(resolvedVolume !== undefined ? { volume: resolvedVolume } : {}),
      ...(item.actId || defaults.actId ? { actId: item.actId ?? defaults.actId } : {}),
    });
  }
  return [...map.values()].sort((a, b) => a.position - b.position);
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx === -1) return [...list, item];
  const next = [...list];
  next[idx] = item;
  return next;
}

function upsertPlanEntity(list: Entity[], item: Entity): Entity[] {
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx === -1) return [...list, item];
  const prev = list[idx];
  const next = [...list];
  next[idx] = {
    ...item,
    aliases: mergeUniqueStrings(prev.aliases, item.aliases),
    locked: mergeUniqueStrings(prev.locked, item.locked),
    related: mergeUniqueStrings(prev.related ?? [], item.related ?? []),
  };
  return next;
}

export async function applyBookPlan(
  workPath: string,
  proposalId: string,
  plan: BookPlanResult,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
  opts: { scale?: WorkScale; baseRevision?: string } = {},
): Promise<{ backupDir: string; writtenPlanFiles: string[] }> {
  const bibleStore = createBibleStore(lock, clock);
  return lock.write({ kind: "work", path: workPath }, async () => {
    const planDir = path.join(workPath, "plan");
    const backupDir = path.join(
      workPath,
      ".zhizhang",
      "trash",
      `plan-${proposalId}-${clock.now()}`,
    );
    await fs.mkdir(backupDir, { recursive: true });
    for (const file of ["card.json", "foundation.json", "structure.json", "outline.json"]) {
      const existing = await readTextIfExists(path.join(planDir, file));
      if (existing !== undefined) await atomicWrite(path.join(backupDir, file), existing);
    }

    const bibleDir = path.join(workPath, "bible");
    const nowIso = clock.iso();
    const provenance = { source: "plan" as const, run: proposalId, at: nowIso };
    const bible = await bibleStore.read(workPath);

    let nextEntities = upsertPlanEntity(bible.entities, {
      id: "ent-protagonist",
      kind: "character",
      name: plan.foundation.protagonist.name,
      aliases: [],
      summary: `目标：${plan.foundation.protagonist.goal}；弱点：${plan.foundation.protagonist.flaw}；金手指：${plan.foundation.protagonist.goldenFinger}`,
      locked: [],
      provenance,
    });
    nextEntities = upsertPlanEntity(nextEntities, {
      id: "ent-worldview",
      kind: "rule",
      name: "世界观与主线冲突",
      aliases: [],
      summary: `${plan.foundation.worldview}；主线冲突：${plan.foundation.coreConflict}`,
      locked: plan.foundation.locks ?? [],
      global: true,
      provenance,
    });
    nextEntities = upsertPlanEntity(nextEntities, {
      id: "ent-power-system",
      kind: "rule",
      name: "升级体系",
      aliases: [],
      summary: plan.foundation.powerSystem,
      locked: [],
      global: true,
      provenance,
    });
    if (plan.foundation.antagonist) {
      const ant = plan.foundation.antagonist;
      nextEntities = upsertPlanEntity(nextEntities, {
        id: "ent-antagonist",
        kind: "character",
        name: ant.name,
        aliases: [],
        summary: `核心对手；诉求：${ant.motivation}${ant.response ? `；反制：${ant.response}` : ""}`,
        locked: [],
        provenance,
      });
    }

    const plannedStates: StateEntry[] = [
      {
        id: "st-plan-protagonist-goal",
        entity: "ent-protagonist",
        field: "目标",
        value: plan.foundation.protagonist.goal,
        since: 1,
        mode: "replace",
        status: "planned",
        provenance,
      },
      {
        id: "st-plan-core-conflict",
        entity: "ent-worldview",
        field: "主线冲突",
        value: plan.foundation.coreConflict,
        since: 1,
        mode: "replace",
        status: "planned",
        provenance,
      },
    ];
    let nextStates = bible.states;
    for (const entry of plannedStates) nextStates = upsertById(nextStates, entry);

    const cardFile = path.join(planDir, "card.json");
    const foundationFile = path.join(planDir, "foundation.json");
    const structureFile = path.join(planDir, "structure.json");
    const outlineFile = path.join(planDir, "outline.json");
    const nextBible = { ...bible, entities: nextEntities, states: nextStates };
    const writes = await Promise.all([
      makeIntentWrite(cardFile, JSON.stringify({ format: FORMAT_VERSION, ...plan.card }, null, 2)),
      makeIntentWrite(foundationFile, JSON.stringify(plan.foundation, null, 2)),
      makeIntentWrite(structureFile, JSON.stringify(plan.structure.volumes, null, 2)),
      makeIntentWrite(outlineFile, JSON.stringify(plan.outline.chapters, null, 2)),
      makeIntentWrite(path.join(bibleDir, BIBLE_FILE_NAME), serializeBibleDocument(nextBible)),
    ]);

    if (opts.scale) {
      const workFile = path.join(workPath, "work.json");
      const existingMeta = await readJson(workFile, WorkMetaSchema).catch(() => undefined);
      if (existingMeta && existingMeta.scale !== opts.scale) {
        const nextMeta = WorkMetaSchema(
          { ...existingMeta, scale: opts.scale, updatedAt: nowIso },
          "work.json",
        );
        writes.push(await makeIntentWrite(workFile, JSON.stringify(nextMeta, null, 2)));
      }
    }

    if (opts.baseRevision) await assertPlanRevision(workPath, opts.baseRevision);
    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `book-apply-${proposalId}`,
        writes,
        meta: { operation: "plan.promote", proposalId },
      },
      lock,
      { kind: "work", path: workPath },
    );
    invalidateBibleCache(bibleDir);
    return { backupDir, writtenPlanFiles: [cardFile, foundationFile, structureFile, outlineFile] };
  });
}

/** 单锁内重读展示版、检查正式基线，全案或增量都只提交一次日志。 */
export async function promotePlanProposal(
  workPath: string,
  proposalId: string,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
  expected?: PlanConfirmation,
): Promise<{ proposalId: string; promoted: string[] }> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const { payload, revision, baseRevision } = await inspectPlanProposal(workPath, proposalId);
    assertRevisionMatch(expected?.revision, revision, "规划提案已重新暂存，请核对新提案后再确认", {
      requireExpected: true,
    });
    assertRevisionMatch(
      expected?.baseRevision,
      baseRevision,
      "原规划已改变，请重新生成并核对提案",
      { requireExpected: true },
    );
    const { card, foundation, volumes, outlines } = payload;
    if (card && foundation && volumes && outlines) {
      await applyBookPlan(
        workPath,
        proposalId,
        {
          card,
          foundation,
          structure: { volumes },
          outline: { chapters: outlines },
          outlineCount: outlines.length,
        },
        lock,
        clock,
        { baseRevision },
      );
      return { proposalId, promoted: ["card", "foundation", "volumes", "outlines", "bible"] };
    }
    const promoted: string[] = [];
    const dir = path.join(workPath, "plan"),
      writes = [];
    const write = async (file: string, val: unknown) =>
      makeIntentWrite(path.join(dir, file), JSON.stringify(val, null, 2));
    if (volumes) {
      writes.push(await write("structure.json", normalizeVolumes(volumes)));
      promoted.push("volumes");
    }
    if (outlines) {
      const current =
        (await readJson(path.join(dir, "outline.json"), arr(ChapterOutlineSchema))) ?? [];
      if (new Set(current.map((o) => o.position)).size !== current.length)
        throw new AppError("storage.conflict", "已有章纲包含重复章号，请先核对");
      writes.push(await write("outline.json", mergeChapterOutlines(current, outlines)));
      promoted.push("outlines");
    }
    if (card) {
      writes.push(await write("card.json", { format: FORMAT_VERSION, ...card }));
      promoted.push("card");
    }
    if (foundation) {
      writes.push(await write("foundation.json", foundation));
      promoted.push("foundation");
    }
    await assertPlanRevision(workPath, baseRevision);
    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `plan-promote-${proposalId}-${revision.slice(0, 12)}`,
        writes,
        meta: { operation: "plan.promote", proposalId, revision },
      },
      lock,
      { kind: "work", path: workPath },
    );
    return { proposalId, promoted };
  });
}
