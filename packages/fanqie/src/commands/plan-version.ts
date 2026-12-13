import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  readJson,
  readTextIfExists,
  resolveResourcePath,
  sha256,
} from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { arr, obj, opt, parseJson, str } from "@zhizhang/core/schema";
import {
  BookCardFileSchema,
  BookCardSchema,
  BookFoundationSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
} from "../domain/plan-schemas.js";

const staged = obj({
  card: opt(BookCardSchema),
  foundation: opt(BookFoundationSchema),
  volumes: opt(arr(BookVolumeSchema)),
  outlines: opt(arr(ChapterOutlineSchema)),
});
const head = obj({ revision: str({ min: 64, max: 64 }) });
type ProposalParts = ReturnType<typeof staged>;
export type StagedPlanInput = ProposalParts & { proposalId: string };
export interface PlanConfirmation {
  revision: string;
  baseRevision: string;
}
const parts = [
  ["card", "card.json"],
  ["foundation", "foundation.json"],
  ["volumes", "structure.json"],
  ["outlines", "outline.json"],
] as const;
function listParts(payload: ProposalParts) {
  const files = parts.filter(([key]) => payload[key] !== undefined).map(([, name]) => name);
  if (!files.length)
    throw new AppError("input.invalid", "规划提案至少包含书卡、创作基石、卷幕或章纲之一");
  if (
    payload.outlines &&
    new Set(payload.outlines.map((row) => row.position)).size !== payload.outlines.length
  )
    throw new AppError("input.invalid", "同一规划提案内不能有重复章号");
  return files;
}

// 原样校验四份规划及未立项时的创意基线。缺失、空串、读失败三者不能互相替代。
export async function planRevision(work: string): Promise<string> {
  const names = [...parts.map(([, name]) => name), "premise.md"];
  const versions = await Promise.all(
    names.map((name) => readTextIfExists(resolveResourcePath(work, "plan", name))),
  );
  return sha256(JSON.stringify(versions));
}
export async function assertPlanRevision(work: string, expected: string) {
  assertRevisionMatch(
    expected,
    await planRevision(work),
    "书卡、前提或章纲已改动，请刷新规划后重新生成提案或执行 context_build。",
    { requireExpected: true },
  );
}

/**
 * 章节级规划快照：仅绑定全书核心（card/foundation/premise）+ 目标章所属卷幕与当章章纲，
 * 避免写前章期间滚动补充后章章纲时误废当前章的写前票与待审候选。
 */
export async function chapterPlanRevision(work: string, position: number): Promise<string> {
  const [cardRaw, foundationRaw, premiseRaw, structureRaw, outlineRaw] = await Promise.all([
    readTextIfExists(resolveResourcePath(work, "plan", "card.json")),
    readTextIfExists(resolveResourcePath(work, "plan", "foundation.json")),
    readTextIfExists(resolveResourcePath(work, "plan", "premise.md")),
    readTextIfExists(resolveResourcePath(work, "plan", "structure.json")),
    readTextIfExists(resolveResourcePath(work, "plan", "outline.json")),
  ]);
  let volumeSlice: unknown = structureRaw ?? null;
  if (structureRaw !== undefined) {
    try {
      const volumes = parseJson(structureRaw, arr(BookVolumeSchema), "plan.structure");
      const vol = volumes.find((v) => position >= v.startChapter && position <= v.endChapter);
      const act = vol?.acts?.find(
        (a) =>
          a.startChapter !== undefined &&
          a.endChapter !== undefined &&
          position >= a.startChapter &&
          position <= a.endChapter,
      );
      volumeSlice = vol
        ? {
            volume: vol.volume,
            title: vol.title,
            summary: vol.summary,
            entryCondition: vol.entryCondition,
            exitGoal: vol.exitGoal,
            startChapter: vol.startChapter,
            endChapter: vol.endChapter,
            act: act ?? null,
          }
        : null;
    } catch {
      volumeSlice = structureRaw;
    }
  }
  let outlineSlice: unknown = outlineRaw ?? null;
  if (outlineRaw !== undefined) {
    try {
      const outlines = parseJson(outlineRaw, arr(ChapterOutlineSchema), "plan.outline");
      const relevant = outlines.filter(
        (o) => o.position === position || (o.position < position && o.deferUntil === position),
      );
      outlineSlice = relevant;
    } catch {
      outlineSlice = outlineRaw;
    }
  }
  return sha256(
    JSON.stringify([
      cardRaw ?? null,
      foundationRaw ?? null,
      premiseRaw ?? null,
      volumeSlice,
      outlineSlice,
    ]),
  );
}

export async function assertChapterPlanRevision(work: string, position: number, expected: string) {
  const scoped = await chapterPlanRevision(work, position);
  if (expected === scoped) return;
  // 向下兼容：若调用方持有的是整套规划哈希且整套规划也未变，则放行。
  const full = await planRevision(work);
  if (expected === full) return;
  assertRevisionMatch(
    expected,
    scoped,
    "本书核心规划或本章章纲已改动，请重新执行 context_build 核对后再暂存或采纳。",
    { requireExpected: true },
  );
}

export function proposalDirOf(workPath: string, proposalId: string) {
  return resolveResourcePath(workPath, "plan", "proposals", proposalId);
}

/** 同名重存替换整份暂存案；确认后只有列明的分区写入正式规划。先写不可变内容，再切换唯一的活动指针。 */
export async function stagePlanProposal(
  work: string,
  input: StagedPlanInput,
  lock: LockService = defaultLockService,
) {
  return lock.write({ kind: "work", path: work }, async () => {
    const { proposalId, card, foundation, volumes, outlines } = input;
    const dir = proposalDirOf(work, proposalId);
    const payload = staged({ card, foundation, volumes, outlines });
    const files = listParts(payload);
    const raw = JSON.stringify(payload, null, 2);
    const revision = sha256(raw),
      baseRevision = await planRevision(work);
    const file = path.join(dir, revision + ".json");
    const old = await readTextIfExists(file);
    if (old === undefined) await atomicWrite(file, raw);
    else if (old !== raw)
      throw new AppError("storage.conflict", "暂存版本内容不完整，请先保留现场");
    await atomicWrite(path.join(dir, "active.json"), JSON.stringify({ revision }));
    return { proposalId, files, dir, revision, baseRevision };
  });
}
async function legacyPayload(dir: string) {
  const card = await readJson(path.join(dir, "card.json"), BookCardFileSchema);
  const foundation = await readJson(path.join(dir, "foundation.json"), BookFoundationSchema);
  const volumes = await readJson(path.join(dir, "structure.json"), arr(BookVolumeSchema));
  const outlines = await readJson(path.join(dir, "outline.json"), arr(ChapterOutlineSchema));
  if (!card && !foundation && !volumes && !outlines)
    throw new AppError("input.not_found", "未找到可晋升的规划提案");
  const { format: _format, ...book } = card ?? { format: undefined };
  return staged({ card: card ? book : undefined, foundation, volumes, outlines });
}
export async function inspectPlanProposal(work: string, proposalId: string) {
  const dir = proposalDirOf(work, proposalId);
  const pointer = await readJson(path.join(dir, "active.json"), head);
  let payload: ProposalParts;
  if (pointer) {
    if (!/^[a-f0-9]{64}$/.test(pointer.revision))
      throw new AppError("storage.format_unsupported", "暂存提案版本格式无效");
    const raw = await readTextIfExists(path.join(dir, pointer.revision + ".json"));
    if (!raw || sha256(raw) !== pointer.revision)
      throw new AppError("storage.conflict", "暂存提案版本与内容不一致，请重新暂存");
    payload = parseJson(raw, staged, "plan.proposal");
  } else payload = await legacyPayload(dir);
  const files = listParts(payload);
  const revision = pointer?.revision ?? sha256(JSON.stringify(payload, null, 2));
  return { payload, files, revision, baseRevision: await planRevision(work) };
}
