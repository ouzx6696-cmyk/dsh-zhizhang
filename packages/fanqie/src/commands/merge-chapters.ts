import { randomBytes } from "node:crypto";
import { HISTORY_SLOTS, remapHistorySlots } from "./chapter-history.js";
import { backupDigest } from "./merge-snapshot.js";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  readJson,
  readTextIfExists,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { arr } from "@zhizhang/core/schema";
import { createBibleStore } from "../bible/store.js";
import {
  countChineseWords,
  serializeChapterMarkdown,
  type ChapterDocument,
} from "../domain/chapter.js";
import { BookVolumeSchema, ChapterOutlineSchema } from "../domain/plan-schemas.js";
import { readWorkMeta } from "../storage/work.js";
import type { ChapterRowView } from "../view/snapshot.js";
import { listChapters, chapterRevision, readChapter } from "./chapter.js";
import { buildRemappedReferencesJson } from "./library.js";
import { backupMergeExtras } from "./merge-artifacts.js";
import {
  executeMergePostCommit,
  writePendingMerge,
  type MergePostCommitHooks,
  type PendingMergeRecord,
} from "./merge-recovery.js";
import {
  foldMergedOutlines,
  formatRenamedChapterId,
  mergeChapterFrontMatter,
  remapChapterRefMap,
  remapVolumes,
  resolvePublishedPosition,
  scanOverflowRefs,
} from "./merge-remap.js";

export interface MergeChaptersInput {
  chapterIds: string[];
  title?: string;
  renumberSubsequent?: boolean;
}

export interface MergeChaptersResult {
  keptChapterId: string;
  removedChapterIds: string[];
  renumbered: Array<{ from: string; to: string; fromPosition: number; toPosition: number }>;
  backupDir: string;
  overflowRefs: string[];
  wordCount: number;
}

/** 安全合并未发布连续草稿章节：拦截已发布章节、备份、事务落盘合并正文、重排后续章号并同步 plan/bible/candidates。 */
export async function mergeChapters(
  workPath: string,
  input: MergeChaptersInput,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
  hooks?: MergePostCommitHooks,
): Promise<MergeChaptersResult> {
  const uniqueIds = Array.from(new Set(input.chapterIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length < 2) {
    throw new AppError("input.invalid", "合章至少需要 2 个不同的章节", {
      chapterIds: input.chapterIds,
    });
  }

  return lock.write({ kind: "work", path: workPath }, async () => {
    const [workMeta, allRows] = await Promise.all([readWorkMeta(workPath), listChapters(workPath)]);
    const rowMap = new Map(allRows.map((r) => [r.id, r]));
    const targetRows: ChapterRowView[] = [];
    for (const id of uniqueIds) {
      const row = rowMap.get(id);
      if (!row) throw new AppError("input.not_found", `未找到待合并章节：${id}`, { chapterId: id });
      targetRows.push(row);
    }
    const mergedRows = [...targetRows].sort((a, b) => a.position - b.position);
    if (mergedRows[0].position <= 0) {
      throw new AppError("input.invalid", "序章或未编号章节不支持与正文章节合并", {
        chapterIds: mergedRows.map((r) => r.id),
      });
    }
    for (let i = 1; i < mergedRows.length; i++) {
      if (mergedRows[i].position !== mergedRows[i - 1].position + 1) {
        throw new AppError("input.invalid", "仅支持合并相邻且连续编号的章节", {
          chapterIds: mergedRows.map((r) => r.id),
        });
      }
    }

    const publishedPos = resolvePublishedPosition(workMeta.publishedThrough, allRows);
    if (publishedPos !== null) {
      const blocked = mergedRows.filter((r) => r.position <= publishedPos);
      if (blocked.length > 0) {
        throw new AppError(
          "gate.denied",
          `禁止合并已发布章节（作品已发布至第 ${publishedPos} 章）：${blocked.map((b) => b.id).join("、")}`,
          { publishedThrough: workMeta.publishedThrough, blocked: blocked.map((b) => b.id) },
        );
      }
    }

    const keptRow = mergedRows[0];
    const removedRows = mergedRows.slice(1);
    const firstPos = keptRow.position;
    const lastPos = mergedRows[mergedRows.length - 1].position;
    const delta = removedRows.length;
    const renumber = Boolean(input.renumberSubsequent);
    const subRows = allRows
      .filter((r) => r.position > lastPos)
      .sort((a, b) => a.position - b.position);

    const backupName = `merge-${clock.now()}-${randomBytes(3).toString("hex")}`;
    const backupDir = await resolveResourcePathAsync(workPath, "history", backupName);
    const existingBackup = await fs.stat(backupDir).catch(() => undefined);
    if (existingBackup) {
      throw new AppError("storage.conflict", `合章备份目录已存在，拒绝覆盖：${backupName}`, {
        backupDir,
      });
    }
    await fs.mkdir(path.join(backupDir, "chapters"), { recursive: true });
    await fs.mkdir(path.join(backupDir, "plan"), { recursive: true });
    await fs.mkdir(path.join(backupDir, "bible"), { recursive: true });

    await fs.mkdir(path.join(backupDir, "candidates"));
    const toBackup = renumber ? [...mergedRows, ...subRows] : mergedRows;
    const mergedDocs = await Promise.all(mergedRows.map((r) => readChapter(workPath, r.id)));
    const subDocs = renumber
      ? await Promise.all(subRows.map((r) => readChapter(workPath, r.id)))
      : [];

    if ([...mergedDocs, ...subDocs].some((d) => d.approvalChanged))
      throw new AppError("storage.conflict", "待重排章节存在审定后外部修改，请先逐章复核。");
    await Promise.all(
      toBackup.map(async (row) => {
        const src = await resolveResourcePathAsync(workPath, "chapters", `${row.id}.md`);
        const raw = await readTextIfExists(src);
        if (raw === undefined) throw new AppError("storage.conflict", "备份时章节已变化");
        await atomicWrite(path.join(backupDir, "chapters", `${row.id}.md`), raw);
      }),
    );

    const planDir = path.join(workPath, "plan");
    for (const file of ["structure.json", "outline.json", HISTORY_SLOTS]) {
      const raw = await readTextIfExists(path.join(planDir, file));
      if (raw !== undefined) await atomicWrite(path.join(backupDir, "plan", file), raw);
    }
    const bibleDir = path.join(workPath, "bible");
    for (const name of await fs.readdir(bibleDir)) {
      if (!name.endsWith(".json")) continue;
      const raw = await readTextIfExists(path.join(bibleDir, name));
      if (raw === undefined) throw new AppError("storage.conflict", "备份时设定集已变化");
      await atomicWrite(path.join(backupDir, "bible", name), raw);
    }
    await backupMergeExtras(
      workPath,
      backupDir,
      toBackup.map((r) => r.id),
    );

    const mergedBody = mergedDocs
      .map((d) => d.body.trim())
      .filter(Boolean)
      .join("\n\n");
    const nextTitle = input.title?.trim() || mergedDocs[0].meta.title || keptRow.id;
    const nextMeta = mergeChapterFrontMatter(mergedDocs, keptRow.id, nextTitle, "");
    const keptDoc: ChapterDocument = { meta: nextMeta, body: mergedBody };
    keptDoc.meta.revision = chapterRevision(keptDoc);
    const keptPath = await resolveResourcePathAsync(workPath, "chapters", `${keptRow.id}.md`);

    const writes: IntentWrite[] = [
      await makeIntentWrite(keptPath, serializeChapterMarkdown(keptDoc)),
    ];
    const writtenDocs: Array<{ filePath: string; doc: ChapterDocument; id: string }> = [
      { filePath: keptPath, doc: keptDoc, id: keptRow.id },
    ];
    const writtenIds = new Set<string>([keptRow.id]);

    const renumbered: MergeChaptersResult["renumbered"] = [];
    const idMap = new Map<string, string>();
    for (const r of removedRows) idMap.set(r.id, keptRow.id);
    if (renumber && subRows.length > 0) {
      for (let i = 0; i < subRows.length; i++) {
        const oldRow = subRows[i];
        const nextPos = oldRow.position - delta;
        const nextId = formatRenamedChapterId(oldRow.id, nextPos);
        idMap.set(oldRow.id, nextId);
        renumbered.push({
          from: oldRow.id,
          to: nextId,
          fromPosition: oldRow.position,
          toPosition: nextPos,
        });
        const doc = subDocs[i];
        const updatedDoc: ChapterDocument = { meta: { ...doc.meta, id: nextId }, body: doc.body };
        const dstPath = await resolveResourcePathAsync(workPath, "chapters", `${nextId}.md`);
        updatedDoc.meta.revision = chapterRevision(updatedDoc);
        writes.push(await makeIntentWrite(dstPath, serializeChapterMarkdown(updatedDoc)));
        writtenDocs.push({ filePath: dstPath, doc: updatedDoc, id: nextId });
        writtenIds.add(nextId);
      }
    }

    const mapPos = (pos: number): number =>
      pos >= firstPos && pos <= lastPos ? firstPos : renumber && pos > lastPos ? pos - delta : pos;

    const structureFile = path.join(planDir, "structure.json");
    const rawVolumes = await readJson(structureFile, arr(BookVolumeSchema));
    const syncedTexts: string[] = [];
    if (rawVolumes) {
      const nextVolumes = remapVolumes(rawVolumes, firstPos, lastPos, delta, renumber);
      const volText = JSON.stringify(nextVolumes, null, 2);
      syncedTexts.push(volText);
      writes.push(await makeIntentWrite(structureFile, volText));
    }

    const outlineFile = path.join(planDir, "outline.json");
    const rawOutlines = await readJson(outlineFile, arr(ChapterOutlineSchema));
    if (rawOutlines) {
      const nextOutlines = foldMergedOutlines(rawOutlines, firstPos, lastPos, mapPos);
      const outText = JSON.stringify(nextOutlines, null, 2);
      syncedTexts.push(outText);
      writes.push(await makeIntentWrite(outlineFile, outText));
    }

    const nextRefsText = await buildRemappedReferencesJson(workPath, idMap);
    if (nextRefsText !== undefined) {
      syncedTexts.push(nextRefsText);
      writes.push(await makeIntentWrite(path.join(planDir, "references.json"), nextRefsText));
    }

    const removedIds = removedRows.map((r) => r.id);
    writes.push(
      await makeIntentWrite(
        path.join(planDir, HISTORY_SLOTS),
        await remapHistorySlots(workPath, removedIds, renumbered),
      ),
    );
    const obsoleteIds = [...removedIds, ...(renumber ? subRows.map((r) => r.id) : [])].filter(
      (id) => !writtenIds.has(id),
    );
    const bibleStore = createBibleStore(lock, clock);
    const bible = await bibleStore.read(workPath);
    const nextBible = remapChapterRefMap(bible, mapPos, idMap, keptRow.id, firstPos, lastPos);
    const intentId = `chapter-merge-${keptRow.id}-${clock.now()}`;
    const keptAfterHash = sha256(writes[0].after);
    const pendingRecord: PendingMergeRecord = {
      workPath,
      backupDir,
      keptChapterId: keptRow.id,
      intentId,
      commitDone: false,
      backupHash: await backupDigest(backupDir),
      nextBibleHash: sha256(JSON.stringify(nextBible, null, 2)),
      keptAfterHash,
      targets: writes.map((w) => ({
        file: path.relative(workPath, w.path),
        hash: sha256(w.after),
      })),
      removedIds,
      obsoleteIds,
      writtenIds: [...writtenIds],
      backedUpIds: toBackup.map((r) => r.id),
      renumbered: renumbered.map((item) => ({ from: item.from, to: item.to })),
      completedSteps: [],
      createdAt: clock.iso(),
    };
    await writePendingMerge(pendingRecord, nextBible);

    await commitIntent(
      path.join(workPath, ".journal"),
      {
        format: FORMAT_VERSION,
        id: intentId,
        writes,
        meta: { operation: "chapter.merge", keptChapterId: keptRow.id },
      },
      lock,
      { kind: "work", path: workPath },
    );
    pendingRecord.commitDone = true;
    await writePendingMerge(pendingRecord);

    await executeMergePostCommit(workPath, pendingRecord, nextBible, lock, clock, hooks);
    syncedTexts.push(JSON.stringify(nextBible));

    const removedSet = new Set(removedIds);
    const maxValidPos = renumber
      ? Math.max(firstPos, ...subRows.map((r) => r.position - delta))
      : Math.max(firstPos, ...allRows.filter((r) => !removedSet.has(r.id)).map((r) => r.position));
    return {
      keptChapterId: keptRow.id,
      removedChapterIds: removedIds,
      renumbered,
      backupDir,
      overflowRefs: scanOverflowRefs(syncedTexts, maxValidPos, removedIds),
      wordCount: countChineseWords(mergedBody),
    };
  });
}
