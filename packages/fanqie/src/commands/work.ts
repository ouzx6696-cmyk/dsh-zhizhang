import { systemClock } from "@zhizhang/core/clock";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent, readJson } from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { createWorkLayout, readWorkMeta, WorkMetaSchema, type WorkMeta } from "../storage/work.js";

export interface WorkSummary {
  id: string;
  title: string;
  workPath: string;
  grade: WorkMeta["grade"];
  scale?: WorkMeta["scale"];
  profile: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
  targetTotalWords?: number;
  created: string;
  updatedAt?: string;
}

export async function createWork(
  workPath: string,
  input: {
    id: string;
    title: string;
    writing?: WorkMeta["writing"];
    profile?: string;
    grade?: WorkMeta["grade"];
    scale?: WorkMeta["scale"];
  },
  lock: LockService = defaultLockService,
): Promise<WorkMeta> {
  return createWorkLayout(
    workPath,
    {
      id: input.id,
      title: input.title,
      writing: input.writing,
      profile: input.profile,
      grade: input.grade,
      ...(input.scale ? { scale: input.scale } : {}),
      nowIso: systemClock.iso(),
    },
    lock,
  );
}

export async function getWork(workPath: string): Promise<WorkMeta> {
  return readWorkMeta(workPath);
}

export async function listWorks(worksRoot: string): Promise<WorkSummary[]> {
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(worksRoot, { withFileTypes: true });
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", `无法读取作品目录：${worksRoot}`, { worksRoot });
  }

  const works: WorkSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const workPath = path.join(worksRoot, entry.name);
    const meta = await readJson(path.join(workPath, "work.json"), WorkMetaSchema).catch(
      () => undefined,
    );
    if (!meta) continue;
    works.push({
      id: meta.id,
      title: meta.title,
      workPath,
      grade: meta.grade,
      ...(meta.scale ? { scale: meta.scale } : {}),
      profile: meta.profile,
      ...(meta.tags ? { tags: meta.tags } : {}),
      ...(meta.pinned !== undefined ? { pinned: meta.pinned } : {}),
      ...(meta.archived !== undefined ? { archived: meta.archived } : {}),
      ...(meta.targetTotalWords !== undefined ? { targetTotalWords: meta.targetTotalWords } : {}),
      created: meta.created,
      ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
    });
  }
  return works.sort((a, b) => a.created.localeCompare(b.created));
}

export async function updateWorkSettings(
  workPath: string,
  patch: Partial<WorkMeta["settings"]> & {
    grade?: WorkMeta["grade"];
    scale?: WorkMeta["scale"];
    writing?: WorkMeta["writing"];
    profile?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
    targetTotalWords?: number;
    publishedThrough?: string;
    dailyTargetChars?: number;
    synopsis?: string;
  },
  lock: LockService = defaultLockService,
): Promise<WorkMeta> {
  return lock.write({ kind: "work", path: workPath }, async () => {
    const meta = await readWorkMeta(workPath);
    const nextPublishedThrough =
      patch.publishedThrough === undefined
        ? meta.publishedThrough
        : patch.publishedThrough.trim() || undefined;
    if (nextPublishedThrough !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(nextPublishedThrough)) {
      throw new AppError(
        "input.invalid",
        `已发布章号格式无效：${nextPublishedThrough}（需为字母、数字、下划线或连字符，如 ch-030）`,
        { field: "publishedThrough", value: nextPublishedThrough },
      );
    }
    const baseMeta = { ...meta };
    delete baseMeta.publishedThrough;
    const updated: WorkMeta = {
      ...baseMeta,
      grade: patch.grade ?? meta.grade,
      ...(patch.scale !== undefined ? { scale: patch.scale } : {}),
      ...(patch.writing ? { writing: { ...meta.writing, ...patch.writing } } : {}),
      profile: patch.profile ?? meta.profile,
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      ...(patch.targetTotalWords !== undefined ? { targetTotalWords: patch.targetTotalWords } : {}),
      ...(nextPublishedThrough !== undefined ? { publishedThrough: nextPublishedThrough } : {}),
      ...(patch.dailyTargetChars !== undefined ? { dailyTargetChars: patch.dailyTargetChars } : {}),
      ...(patch.synopsis !== undefined ? { synopsis: patch.synopsis } : {}),
      updatedAt: systemClock.iso(),
      settings: {
        requireEditorPass: patch.requireEditorPass ?? meta.settings.requireEditorPass,
        targetWords: patch.targetWords ?? meta.settings.targetWords,
        previousTextMode: patch.previousTextMode ?? meta.settings.previousTextMode,
      },
    };
    const validated = WorkMetaSchema(updated, "work.json");
    await atomicWrite(path.join(workPath, "work.json"), JSON.stringify(validated, null, 2));
    return validated;
  });
}
