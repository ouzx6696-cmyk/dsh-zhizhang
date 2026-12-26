import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sha256 } from "@zhizhang/core/fs";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { withTempDir } from "../../support/fixtures.mjs";
import {
  createWork,
  updatePublicationProtection,
  updateWorkSettings,
} from "../../../packages/fanqie/src/commands/work.js";
import {
  saveChapter,
  readChapter,
  reviewChapter,
  finalizeChapter,
  reopenChapter,
} from "../../../packages/fanqie/src/commands/chapter.js";
import { replayProtectedWorkIntents } from "../../../packages/fanqie/src/commands/chapter-protection.js";
import {
  mergeChapters,
  previewMergeChapters,
} from "../../../packages/fanqie/src/commands/merge-chapters.js";
import {
  listPendingMerges,
  resumePendingMerge,
  rollbackPendingMerge,
} from "../../../packages/fanqie/src/commands/merge-recovery.js";

const denied = { code: "gate.denied" };
const conflict = { code: "storage.conflict" };
const protect = (work, patch) => updatePublicationProtection(work, { confirmed: true, ...patch });
const merge = { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true };
function book(run) {
  return withTempDir("zz-protect-", async (root) => {
    const work = path.join(root, "book");
    await createWork(work, { id: "book", title: "连载" });
    const docs = [];
    for (const i of [1, 2, 3, 4])
      docs.push(await saveChapter(work, { chapterId: `ch-00${i}`, body: `原稿${i}` }));
    await run(work, docs);
  });
}

test("边界和定时锁在正式写入、重开和审定前生效，解除需确认和新鲜快照", () =>
  book(async (work, [first, second]) => {
    const chapterId = first.meta.id;
    const expectedRevision = first.meta.revision;
    const final = await saveChapter(work, {
      chapterId: second.meta.id,
      expectedRevision: second.meta.revision,
      status: "final",
      body: second.body,
    });
    await assert.rejects(
      updatePublicationProtection(work, { scheduledLocks: [chapterId] }),
      denied,
    );
    await protect(work, { publishedThrough: "C001", scheduledLocks: ["CH-002", "ch-002"] });
    await assert.rejects(updateWorkSettings(work, { publishedThrough: "" }), denied);
    await assert.rejects(
      protect(work, {
        scheduledLocks: [],
        expectedProtection: { publishedThrough: "", scheduledLocks: [] },
      }),
      conflict,
    );
    await assert.rejects(saveChapter(work, { chapterId, expectedRevision, body: "替换" }), denied);
    await assert.rejects(saveChapter(work, { chapterId: "ch-001_2", body: "别名" }), denied);
    await assert.rejects(
      reviewChapter(work, { chapterId, expectedRevision, verdict: "pass" }),
      denied,
    );
    await assert.rejects(finalizeChapter(work, { chapterId, expectedRevision }), denied);
    await assert.rejects(reopenChapter(work, second.meta.id, final.meta.revision), denied);
    await assert.rejects(protect(work, { publishedThrough: "unknown" }), { code: "input.invalid" });
    await assert.rejects(protect(work, { scheduledLocks: ["../escape"] }), {
      code: "input.invalid",
    });
    await assert.rejects(protect(work, { scheduledLocks: ["ch-999"] }), {
      code: "input.invalid",
    });
    await assert.rejects(protect(work, { scheduledLocks: ["2"] }), {
      code: "input.invalid",
    });
    assert.deepEqual(await fs.readdir(path.join(work, "history")), []);
    await protect(work, {
      publishedThrough: "",
      scheduledLocks: [],
      expectedProtection: { publishedThrough: "C001", scheduledLocks: ["ch-002"] },
    });
    await reopenChapter(work, second.meta.id, final.meta.revision);
    await saveChapter(work, { chapterId, expectedRevision, body: "新稿" });
    assert.equal((await fs.readdir(path.join(work, "history"))).length, 2);
  }));

test("合章预览检查后续改号、定稿和旧版本，拒绝后不建备份", () =>
  book(async (work, docs) => {
    const preview = await previewMergeChapters(work, merge);
    assert.deepEqual(
      preview.renumbered.map((r) => [r.from, r.to]),
      [
        ["ch-003", "ch-002"],
        ["ch-004", "ch-003"],
      ],
    );
    const change = { ...merge, expectedRevisions: preview.expectedRevisions };
    await protect(work, { scheduledLocks: ["ch-004"] });
    await assert.rejects(mergeChapters(work, change), denied);
    await protect(work, { scheduledLocks: [] });
    const next = await saveChapter(work, {
      chapterId: "ch-004",
      expectedRevision: docs[3].meta.revision,
      body: "另存",
    });
    await assert.rejects(mergeChapters(work, change), conflict);
    await saveChapter(work, {
      chapterId: "ch-004",
      expectedRevision: next.meta.revision,
      body: next.body,
      status: "final",
    });
    await assert.rejects(previewMergeChapters(work, merge), denied);
    assert.equal(
      (await fs.readdir(path.join(work, "history"))).some((n) => n.startsWith("merge-")),
      false,
    );
  }));

test("中断后重新保护的章节阻止合章续尾与回滚，解锁后候选来源同步", () =>
  book(async (work) => {
    const dir = path.join(work, "candidates", "ch-004");
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "trial.meta.json"),
      JSON.stringify({
        chapterId: "ch-004",
        derivedFrom: { chapterId: "ch-003", sourceHash: "旧版" },
      }),
    );
    await assert.rejects(
      mergeChapters(work, merge, undefined, undefined, {
        beforeStep() {
          throw Error("断写");
        },
      }),
      { code: "storage.io" },
    );
    const [item] = await listPendingMerges(work);
    await protect(work, { scheduledLocks: ["ch-004"] });
    await assert.rejects(resumePendingMerge(work, item.backupDir), denied);
    await assert.rejects(rollbackPendingMerge(work, item.backupDir), denied);
    assert.equal((await readChapter(work, "ch-004")).body, "原稿4");
    await protect(work, { scheduledLocks: [] });
    await resumePendingMerge(work, item.backupDir);
    const meta = JSON.parse(
      await fs.readFile(path.join(work, "candidates", "ch-003", "trial.meta.json"), "utf8"),
    );
    assert.deepEqual(meta, {
      chapterId: "ch-003",
      derivedFrom: { chapterId: "ch-002", sourceHash: "旧版" },
    });
  }));

test("存在未完成的合章时拒绝再次发起合章", () =>
  book(async (work) => {
    await assert.rejects(
      mergeChapters(work, merge, undefined, undefined, {
        beforeStep() {
          throw Error("断写");
        },
      }),
      { code: "storage.io" },
    );
    assert.ok((await listPendingMerges(work)).length > 0);
    await assert.rejects(previewMergeChapters(work, merge), { code: "gate.denied" });
    await assert.rejects(mergeChapters(work, merge), { code: "gate.denied" });
  }));

test("通用恢复按当前定时锁保护正文，保留原始日志", () =>
  book(async (work) => {
    const file = path.join(work, "chapters", "ch-001.md");
    const raw = await fs.readFile(file, "utf8");
    const journal = path.join(work, ".journal");
    await fs.mkdir(journal, { recursive: true });
    await fs.writeFile(
      path.join(journal, "test.json"),
      JSON.stringify({
        format: FORMAT_VERSION,
        id: "test",
        writes: [{ path: file, beforeHash: sha256(raw), after: raw.replace("原稿1", "新稿") }],
        meta: {},
      }),
    );
    await protect(work, { scheduledLocks: ["ch-001"] });
    await assert.rejects(replayProtectedWorkIntents(work), denied);
    assert.equal(await fs.readFile(file, "utf8"), raw);
    await protect(work, { scheduledLocks: [] });
    assert.deepEqual((await replayProtectedWorkIntents(work)).resumed, ["test"]);
    assert.equal((await readChapter(work, "ch-001")).body, "新稿");
  }));
