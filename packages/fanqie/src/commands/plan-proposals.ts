import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, readJson, readTextIfExists, resolveResourcePath } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite } from "@zhizhang/core/journal";
import { createLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { arr } from "@zhizhang/core/schema";
import { BIBLE_FILE_NAME, invalidateBibleCache } from "../bible/cache.js";
import { serializeBibleDocument } from "../bible/io.js";
import { createBibleStore } from "../bible/store.js";
import type { Entity, StateEntry } from "../bible/types.js";
import { mergeUniqueStrings } from "../bible/view.js";
import {
  BookCardFileSchema,
  BookFoundationSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
  type BookCardOutput,
  type BookFoundationOutput,
  type BookPlanResult,
  type BookVolume,
  type ChapterOutlineItem,
} from "../domain/plan-schemas.js";
import { WorkMetaSchema, type WorkScale } from "../storage/work.js";
import { readWorkPlan, saveWorkPlan } from "./plan.js";

export function proposalDirOf(workPath: string, proposalId: string): string {
  return resolveResourcePath(workPath, "plan", "proposals", proposalId);
}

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
      ...item,
      ...(resolvedVolume !== undefined ? { volume: resolvedVolume } : {}),
      ...(item.actId || defaults.actId ? { actId: item.actId ?? defaults.actId } : {}),
    });
  }
  return [...map.values()].sort((a, b) => a.position - b.position);
}

export interface StagedPlanInput {
  proposalId: string;
  card?: BookCardOutput;
  foundation?: BookFoundationOutput;
  volumes?: BookVolume[];
  outlines?: ChapterOutlineItem[];
}

/** 将 Agent 产出的全书/卷幕/滚动章纲提案写入 plan/proposals/<id>/ 暂存区，不改动正式规划。 */
export async function stagePlanProposal(
  workPath: string,
  input: StagedPlanInput,
): Promise<{ proposalId: string; files: string[]; dir: string }> {
  const dir = proposalDirOf(workPath, input.proposalId);
  const files: string[] = [];
  if (input.card) {
    const file = path.join(dir, "card.json");
    await atomicWrite(file, JSON.stringify({ format: FORMAT_VERSION, ...input.card }, null, 2));
    files.push("card.json");
  }
  if (input.foundation) {
    const file = path.join(dir, "foundation.json");
    await atomicWrite(file, JSON.stringify(input.foundation, null, 2));
    files.push("foundation.json");
  }
  if (input.volumes) {
    const file = path.join(dir, "structure.json");
    await atomicWrite(file, JSON.stringify(input.volumes, null, 2));
    files.push("structure.json");
  }
  if (input.outlines) {
    const file = path.join(dir, "outline.json");
    await atomicWrite(file, JSON.stringify(input.outlines, null, 2));
    files.push("outline.json");
  }
  if (files.length === 0) {
    throw new AppError(
      "input.invalid",
      "规划提案至少包含 card、foundation、volumes 或 outlines 之一",
    );
  }
  return { proposalId: input.proposalId, files, dir };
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
  lock: LockService = createLockService(systemClock),
  clock: Clock = systemClock,
  opts: { scale?: WorkScale } = {},
): Promise<{ backupDir: string; writtenPlanFiles: string[] }> {
  const bibleStore = createBibleStore(lock, clock);
  return lock.write({ kind: "work", path: workPath }, async () => {
    const planDir = path.join(workPath, "plan");
    const backupDir = path.join(workPath, ".zhizhang", "trash", `plan-${proposalId}`);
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

/** 作者确认后晋升暂存提案（支持完整全书规划或增量滚动章纲/卷结构）。 */
export async function promotePlanProposal(
  workPath: string,
  proposalId: string,
  lock: LockService = createLockService(systemClock),
  clock: Clock = systemClock,
): Promise<{ proposalId: string; promoted: string[] }> {
  const dir = proposalDirOf(workPath, proposalId);
  const [card, foundation, volumes, outlines] = await Promise.all([
    readJson(path.join(dir, "card.json"), BookCardFileSchema).catch(() => undefined),
    readJson(path.join(dir, "foundation.json"), BookFoundationSchema).catch(() => undefined),
    readJson(path.join(dir, "structure.json"), arr(BookVolumeSchema)).catch(() => undefined),
    readJson(path.join(dir, "outline.json"), arr(ChapterOutlineSchema)).catch(() => undefined),
  ]);
  if (!card && !foundation && !volumes && !outlines) {
    throw new AppError("input.not_found", `未找到可晋升的规划提案：${proposalId}`, { proposalId });
  }
  if (card && foundation && volumes && outlines) {
    await applyBookPlan(
      workPath,
      proposalId,
      {
        card: {
          title: card.title,
          genre: card.genre,
          hook: card.hook,
          sellingPoints: card.sellingPoints,
          targetAudience: card.targetAudience,
          ...(card.pace ? { pace: card.pace } : {}),
          ...(card.readerPromise ? { readerPromise: card.readerPromise } : {}),
        },
        foundation,
        structure: { volumes },
        outline: { chapters: outlines },
        outlineCount: outlines.length,
      },
      lock,
      clock,
    );
    return { proposalId, promoted: ["card", "foundation", "volumes", "outlines", "bible"] };
  }

  return lock.write({ kind: "work", path: workPath }, async () => {
    const promoted: string[] = [];
    const current = await readWorkPlan(workPath);
    if (volumes || outlines) {
      const mergedOutlines = outlines
        ? mergeChapterOutlines(current.outlines, outlines)
        : undefined;
      await saveWorkPlan(
        workPath,
        {
          ...(volumes ? { volumes } : {}),
          ...(mergedOutlines ? { outlines: mergedOutlines } : {}),
        },
        lock,
        clock,
      );
      if (volumes) promoted.push("volumes");
      if (outlines) promoted.push("outlines");
    }
    const extraWrites = [];
    if (card) {
      extraWrites.push(
        await makeIntentWrite(
          path.join(workPath, "plan", "card.json"),
          JSON.stringify(card, null, 2),
        ),
      );
      promoted.push("card");
    }
    if (foundation) {
      extraWrites.push(
        await makeIntentWrite(
          path.join(workPath, "plan", "foundation.json"),
          JSON.stringify(foundation, null, 2),
        ),
      );
      promoted.push("foundation");
    }
    if (extraWrites.length > 0) {
      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `plan-promote-${proposalId}`,
          writes: extraWrites,
          meta: { operation: "plan.promote", proposalId },
        },
        lock,
        { kind: "work", path: workPath },
      );
    }
    return { proposalId, promoted };
  });
}
