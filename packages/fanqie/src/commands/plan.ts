/**
 * 番茄长篇三级纲要（卷 → 幕 → 章）原子读写命令，以及从章纲一键建章。
 */
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { readJson, readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { arr } from "@zhizhang/core/schema";
import { normalizeVolumes, type WorkPlanView } from "../domain/plan.js";
import {
  BookCardFileSchema,
  BookFoundationSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
  type BookVolume,
  type ChapterOutlineItem,
} from "../domain/plan-schemas.js";
import { assertPlanRevision } from "./plan-version.js";
import { saveChapter } from "./chapter.js";

export async function readWorkPlan(workPath: string): Promise<WorkPlanView> {
  const planDir = path.join(workPath, "plan");
  const [card, foundation, rawVolumes, rawOutlines] = await Promise.all([
    readJson(path.join(planDir, "card.json"), BookCardFileSchema).catch(() => undefined),
    readJson(path.join(planDir, "foundation.json"), BookFoundationSchema).catch(() => undefined),
    readJson(path.join(planDir, "structure.json"), arr(BookVolumeSchema)).catch(() => undefined),
    readJson(path.join(planDir, "outline.json"), arr(ChapterOutlineSchema)).catch(() => undefined),
  ]);

  const volumes = normalizeVolumes(rawVolumes ?? []);
  const outlines = [...(rawOutlines ?? [])].sort((a, b) => a.position - b.position);

  return {
    ...(card
      ? {
          card: {
            title: card.title,
            genre: card.genre,
            hook: card.hook,
            sellingPoints: card.sellingPoints,
            targetAudience: card.targetAudience,
            ...(card.pace ? { pace: card.pace } : {}),
            ...(card.readerPromise ? { readerPromise: card.readerPromise } : {}),
          },
        }
      : {}),
    ...(foundation ? { foundation } : {}),
    volumes,
    outlines,
  };
}

function byPosition(rows: ChapterOutlineItem[]) {
  const result = new Map(rows.map((row) => [row.position, row]));
  if (result.size !== rows.length) throw new AppError("input.invalid", "章纲包含重复章号");
  return result;
}

function mergeOutlines(
  base: ChapterOutlineItem[],
  draft: ChapterOutlineItem[],
  current: ChapterOutlineItem[],
) {
  const original = byPosition(base),
    local = byPosition(draft),
    merged = byPosition(current);
  for (const position of new Set([...original.keys(), ...local.keys()])) {
    const before = original.get(position),
      after = local.get(position),
      disk = merged.get(position);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (
      JSON.stringify(disk) !== JSON.stringify(before) &&
      JSON.stringify(disk) !== JSON.stringify(after)
    ) {
      throw new AppError("storage.conflict", `第 ${position} 章章纲已被修改，请重新核对`, {
        position,
        before,
        after,
        disk,
      });
    }
    if (after) merged.set(position, after);
    else merged.delete(position);
  }
  return [...merged.values()];
}

export async function saveWorkPlan(
  workPath: string,
  input: {
    volumes?: BookVolume[];
    outlines?: ChapterOutlineItem[];
    baseRevision?: string;
    baseVolumes?: BookVolume[];
    baseOutlines?: ChapterOutlineItem[];
  },
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
): Promise<WorkPlanView> {
  if (!input.volumes && !input.outlines) {
    return readWorkPlan(workPath);
  }
  return lock.write({ kind: "work", path: workPath }, async () => {
    const planDir = path.join(workPath, "plan");
    const writes: IntentWrite[] = [];

    if (input.volumes) {
      if (input.baseVolumes) {
        const base = normalizeVolumes(arr(BookVolumeSchema)(input.baseVolumes, "baseVolumes"));
        const current = normalizeVolumes(
          (await readJson(path.join(planDir, "structure.json"), arr(BookVolumeSchema))) ?? [],
        );
        if (JSON.stringify(base) !== JSON.stringify(current))
          throw new AppError("storage.conflict", "卷幕结构已有改动，请保留当前编辑并重新核对");
      }
      const validated = arr(BookVolumeSchema)(input.volumes, "volumes");
      const normalized = normalizeVolumes(validated);
      writes.push(
        await makeIntentWrite(
          path.join(planDir, "structure.json"),
          JSON.stringify(normalized, null, 2),
        ),
      );
    }

    if (input.outlines) {
      const validated = arr(ChapterOutlineSchema)(input.outlines, "outlines");
      const current =
        (await readJson(path.join(planDir, "outline.json"), arr(ChapterOutlineSchema))) ?? [];
      const next = input.baseOutlines
        ? mergeOutlines(
            arr(ChapterOutlineSchema)(input.baseOutlines, "baseOutlines"),
            validated,
            current,
          )
        : validated;
      byPosition(next);
      const sorted = [...next].sort((a, b) => a.position - b.position);
      writes.push(
        await makeIntentWrite(path.join(planDir, "outline.json"), JSON.stringify(sorted, null, 2)),
      );
    }

    if (input.baseRevision) await assertPlanRevision(workPath, input.baseRevision);
    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `plan-save-${clock.now()}`,
        writes,
        meta: { operation: "plan.save" },
      },
      lock,
      { kind: "work", path: workPath },
    );
    return readWorkPlan(workPath);
  });
}

export async function createChapterFromOutline(
  workPath: string,
  input: { position: number; chapterId?: string },
  lock: LockService = defaultLockService,
) {
  const plan = await readWorkPlan(workPath);
  const item = plan.outlines.find((o) => o.position === input.position);
  if (!item) {
    throw new AppError("input.not_found", `未找到第 ${input.position} 章的章纲`, {
      position: input.position,
    });
  }
  const chapterId = input.chapterId?.trim() || `ch-${String(input.position).padStart(3, "0")}`;
  const existing = await readTextIfExists(
    await resolveResourcePathAsync(workPath, "chapters", `${chapterId}.md`),
  );
  if (existing !== undefined) {
    throw new AppError("storage.conflict", `章节 ${chapterId} 已存在，请勿从章纲重复覆盖`, {
      chapterId,
    });
  }
  return saveChapter(
    workPath,
    {
      chapterId,
      title: item.title,
      body: "",
      status: "planned",
      createOnly: true,
    },
    lock,
  );
}
