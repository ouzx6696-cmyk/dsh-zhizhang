import { WritingProfileSchema, type WritingProfile } from "../domain/writing-profile.js";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, createResource, readJson } from "@zhizhang/core/fs";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION, formatTag } from "@zhizhang/core/paths";
import { arr, bool, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { BIBLE_FILE_NAME } from "../bible/cache.js";
import { EMPTY_BIBLE, serializeBibleDocument } from "../bible/io.js";
import { DEFAULT_TARGET_WORDS } from "../domain/draft-rules.js";
import { WORK_SCALES, type WorkScale } from "../domain/status.js";

export { WORK_SCALES, type WorkScale };

export const WorkMetaSchema = obj({
  format: formatTag,
  id: str({ min: 1 }),
  title: str({ min: 1, max: 100 }),
  created: str({ min: 1 }),
  writing: opt(WritingProfileSchema),
  profile: str({ min: 1 }),
  grade: lit("economy", "standard", "premium"),
  scale: opt(lit(...WORK_SCALES)),
  tags: opt(arr(str({ min: 1, max: 40 }), { max: 20 })),
  pinned: opt(bool),
  archived: opt(bool),
  targetTotalWords: opt(int({ min: 1000, max: 20_000_000 })),
  publishedThrough: opt(str()),
  scheduledLocks: opt(arr(str({ min: 1, max: 64 }))),
  dailyTargetChars: opt(int({ min: 500, max: 50000 })),
  synopsis: opt(str({ max: 1000 })),
  updatedAt: opt(str()),
  settings: obj({
    requireEditorPass: bool,
    targetWords: int({ min: 500, max: 20000 }),
    previousTextMode: lit("auto", "full", "tail"),
  }),
});

export type WorkMeta = Infer<typeof WorkMetaSchema>;

export async function createWorkLayout(
  workPath: string,
  input: {
    id: string;
    title: string;
    writing?: WritingProfile;
    profile?: string;
    grade?: "economy" | "standard" | "premium";
    scale?: WorkScale;
    nowIso: string;
  },
  lock: LockService,
): Promise<WorkMeta> {
  const meta: WorkMeta = {
    format: FORMAT_VERSION,
    id: input.id,
    title: input.title,
    created: input.nowIso,
    ...(input.writing ? { writing: WritingProfileSchema(input.writing, "writing") } : {}),
    profile: input.profile ?? "default",
    grade: input.grade ?? "standard",
    ...(input.scale ? { scale: input.scale } : {}),
    tags: undefined,
    pinned: undefined,
    archived: undefined,
    targetTotalWords: undefined,
    publishedThrough: undefined,
    dailyTargetChars: undefined,
    synopsis: undefined,
    updatedAt: input.nowIso,
    settings: {
      requireEditorPass: false,
      targetWords: DEFAULT_TARGET_WORDS,
      previousTextMode: "auto",
    },
  };
  await createResource(
    lock,
    { kind: "work", path: workPath },
    "work.json",
    new AppError("input.invalid", `作品已存在：${input.title}`, { field: "title" }),
    async () => {
      await fs.mkdir(path.join(workPath, "plan"), { recursive: true });
      await fs.mkdir(path.join(workPath, "chapters"), { recursive: true });
      await fs.mkdir(path.join(workPath, "candidates"), { recursive: true });
      await fs.mkdir(path.join(workPath, "history"), { recursive: true });
      await fs.mkdir(path.join(workPath, "bible"), { recursive: true });
      await fs.mkdir(path.join(workPath, ".cache"), { recursive: true });
      await atomicWrite(path.join(workPath, "plan", "structure.json"), JSON.stringify([], null, 2));
      await atomicWrite(
        path.join(workPath, "bible", BIBLE_FILE_NAME),
        serializeBibleDocument(EMPTY_BIBLE),
      );
      await atomicWrite(path.join(workPath, "work.json"), JSON.stringify(meta, null, 2));
    },
  );
  return meta;
}

export async function readWorkMeta(workPath: string): Promise<WorkMeta> {
  const meta = await readJson(path.join(workPath, "work.json"), WorkMetaSchema);
  if (!meta) {
    throw new AppError("input.not_found", `未找到作品：${workPath}`, { workPath });
  }
  return meta;
}
