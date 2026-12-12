import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { commands as fanqieCommands } from "@zhizhang/fanqie";
import { createBibleStore } from "@zhizhang/fanqie/bible";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";

const {
  createWork,
  listChapterHistory,
  listChapters,
  listPendingMerges,
  mergeChapters,
  readChapter,
  readChapterHistorySnapshot,
  readWorkPlan,
  readWorkReferenceBindings,
  resumePendingMerge,
  rollbackPendingMerge,
  saveChapter,
  saveWorkPlan,
  stageCandidateDraft,
  updateWorkSettings,
} = fanqieCommands;

test("mergeChapters 拦截已发布/序章/坏JSON，重排同步 plan/bible/references/candidates 与跨实例缓存", async () => {
  await withTempDir("zz-bible-merge-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const lock = createLockService(clock);
    const workPath = path.join(dir, "work-bible");
    await createWork(workPath, { id: "w-bm", title: "设定重排", grade: "economy" }, lock, clock);
    await saveChapter(workPath, { chapterId: "ch-000", title: "楔子", body: "楔子" }, lock);
    await saveChapter(workPath, { chapterId: "ch-001", title: "一", body: "一" }, lock);
    await saveChapter(workPath, { chapterId: "ch-002", title: "二", body: "二" }, lock);
    await saveChapter(workPath, { chapterId: "ch-003", title: "三", body: "三" }, lock);
    await saveChapter(workPath, { chapterId: "ch-004", title: "四", body: "四" }, lock);

    await saveWorkPlan(
      workPath,
      {
        volumes: [
          {
            volume: 1,
            title: "第一卷",
            summary: "卷一（至第4章结束）",
            startChapter: 1,
            endChapter: 4,
          },
        ],
        outlines: [1, 2, 3, 4].map((p) => ({
          position: p,
          volume: 1,
          title: `章纲${p}`,
          synopsis: `第${p}章`,
          conflict: "冲突",
          hook: "钩子",
        })),
      },
      lock,
      clock,
    );

    const storeA = createBibleStore(lock, clock);
    const storeB = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const pending = await storeA.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "e-hero",
            kind: "character",
            name: "顾青",
            aliases: [],
            summary: "主角",
            locked: [],
            provenance: prov,
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "t-1",
            title: "账本疑点（第4章线索）",
            kind: "mystery",
            opened: 2,
            plannedPayoff: 4,
            beats: [{ chapter: 4, kind: "pay", note: "第4章收回" }],
            status: "open",
          },
        },
      ],
      prov,
    );
    await storeB.decideMany(
      workPath,
      pending.map((p) => p.id),
      "accept",
    );
    assert.equal((await storeA.read(workPath)).pending.length, 0);

    await fs.mkdir(path.join(workPath, "plan"), { recursive: true });
    await fs.writeFile(
      path.join(workPath, "plan", "references.json"),
      JSON.stringify({
        format: FORMAT_VERSION,
        bindings: [
          {
            sourceId: "src-1",
            cardIds: ["c1"],
            scope: "chapter",
            chapterId: "ch-004",
            boundAt: clock.iso(),
          },
        ],
      }),
      "utf8",
    );
    await fs.mkdir(path.join(workPath, "candidates", "ch-004"), { recursive: true });
    await fs.writeFile(
      path.join(workPath, "candidates", "ch-004", "cand-1.md"),
      "# 第4章候选\n\n候选正文",
      "utf8",
    );

    await updateWorkSettings(workPath, { publishedThrough: "ch-001" }, lock);
    await assert.rejects(
      () => mergeChapters(workPath, { chapterIds: ["ch-001", "ch-002"] }, lock, clock),
      (err) => isAppError(err, "gate.denied"),
    );
    await assert.rejects(
      () => mergeChapters(workPath, { chapterIds: ["ch-000", "ch-002"] }, lock, clock),
      (err) => isAppError(err, "input.invalid"),
    );

    const mergeRes = await mergeChapters(
      workPath,
      { chapterIds: ["ch-002", "ch-003"], title: "二三合章", renumberSubsequent: true },
      lock,
      clock,
    );
    assert.equal(mergeRes.keptChapterId, "ch-002");
    assert.deepEqual(mergeRes.removedChapterIds, ["ch-003"]);
    assert.deepEqual(mergeRes.renumbered[0], {
      from: "ch-004",
      to: "ch-003",
      fromPosition: 4,
      toPosition: 3,
    });
    assert.ok(mergeRes.overflowRefs.includes("第4章"));
    assert.deepEqual(
      (await listChapters(workPath)).map((r) => r.id),
      ["ch-000", "ch-001", "ch-002", "ch-003"],
    );
    assert.equal((await readWorkPlan(workPath)).volumes[0].endChapter, 3);
    assert.equal((await storeA.read(workPath)).threads[0].plannedPayoff, 3);
    assert.equal((await readWorkReferenceBindings(workPath))[0].chapterId, "ch-003");
    assert.ok(await fs.stat(path.join(workPath, "candidates", "ch-003", "cand-1.md")));

    // 损坏 structure.json 拦截
    await fs.writeFile(path.join(workPath, "plan", "structure.json"), "{broken", "utf8");
    await assert.rejects(
      () => mergeChapters(workPath, { chapterIds: ["ch-002", "ch-003"] }, lock, clock),
      (err) => isAppError(err, "storage.format_unsupported"),
    );
  });
});

test("合章后处理中断留下 pending.json，支持续尾、回滚、预提交阻断与前缀碰撞防护", async () => {
  await withTempDir("zhizhang-merge-recovery-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);

    // 场景 A：replace_bible 失败 → resumePendingMerge 完成
    const workA = path.join(root, "book-resume");
    await createWork(workA, { id: "book-resume", title: "合章续做", grade: "standard" }, lock);
    await saveChapter(workA, { chapterId: "ch-001", title: "一", body: "第一章内容。" }, lock);
    await saveChapter(workA, { chapterId: "ch-002", title: "二", body: "第二章内容。" }, lock);
    await saveChapter(workA, { chapterId: "ch-003", title: "三", body: "第三章内容。" }, lock);
    let capturedBackup = "";
    await assert.rejects(
      () =>
        mergeChapters(
          workA,
          { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true },
          lock,
          clock,
          {
            beforeStep(step) {
              if (step === "replace_bible") throw new Error("injected disk EPERM");
            },
          },
        ),
      (err) => {
        if (!isAppError(err, "storage.io")) return false;
        capturedBackup = String(err.data?.backupDir ?? "");
        return err.data?.failedStep === "replace_bible" && Boolean(capturedBackup);
      },
    );
    const pendingA = await listPendingMerges(workA);
    assert.deepEqual(pendingA[0]?.remainingSteps, ["replace_bible"]);
    await resumePendingMerge(workA, capturedBackup, lock, clock);
    assert.equal((await listPendingMerges(workA)).length, 0);
    assert.deepEqual(
      (await listChapters(workA)).map((c) => c.id),
      ["ch-001", "ch-002"],
    );

    // 场景 B：remove_obsolete 失败 → rollbackPendingMerge 完整恢复
    const workB = path.join(root, "book-rollback");
    await createWork(workB, { id: "book-rollback", title: "合章回滚", grade: "standard" }, lock);
    await saveChapter(workB, { chapterId: "ch-001", title: "一", body: "原第一章。" }, lock);
    await saveChapter(workB, { chapterId: "ch-002", title: "二", body: "原第二章。" }, lock);
    await saveChapter(workB, { chapterId: "ch-003", title: "三", body: "原第三章。" }, lock);
    let rollbackBackup = "";
    await assert.rejects(
      () =>
        mergeChapters(
          workB,
          { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true },
          lock,
          clock,
          {
            beforeStep(step) {
              if (step === "remove_obsolete") throw new Error("injected EPERM");
            },
          },
        ),
      (err) => {
        rollbackBackup = String(err.data?.backupDir ?? "");
        return isAppError(err, "storage.io");
      },
    );
    const [item] = await listPendingMerges(workB);
    assert.ok(item.rollback.files.length);
    await assert.rejects(rollbackPendingMerge(workB, rollbackBackup, lock, "stale"), {
      code: "storage.conflict",
    });
    const source = path.join(rollbackBackup, "bible");
    await fs.rename(source, source + "-held");
    await assert.rejects(rollbackPendingMerge(workB, rollbackBackup, lock), {
      code: "storage.conflict",
    });
    assert.ok((await listPendingMerges(workB))[0].rollbackError);
    await fs.rename(source + "-held", source);
    await rollbackPendingMerge(workB, rollbackBackup, lock, item.rollback.revision);
    assert.ok(
      (await fs.readdir(path.join(workB, "history"))).some((n) => n.startsWith("before-rollback-")),
    );
    assert.equal((await listPendingMerges(workB)).length, 0);
    assert.deepEqual(
      (await listChapters(workB)).map((c) => c.id),
      ["ch-001", "ch-002", "ch-003"],
    );
    assert.equal((await readChapter(workB, "ch-003")).body, "原第三章。");

    // 场景 C：remap_candidates 失败续尾不丢候选稿
    const workC = path.join(root, "book-cand-retry");
    await createWork(
      workC,
      { id: "book-cand-retry", title: "候选重排幂等", grade: "standard" },
      lock,
    );
    for (const [id, title] of [
      ["ch-001", "一"],
      ["ch-002", "二"],
      ["ch-003", "三"],
      ["ch-004", "四"],
    ]) {
      await saveChapter(workC, { chapterId: id, title, body: title }, lock);
    }
    await stageCandidateDraft(
      workC,
      { chapterId: "ch-003", candidateId: "cand-3", title: "三候选", body: "第三章候选正文" },
      lock,
      clock,
    );
    await stageCandidateDraft(
      workC,
      { chapterId: "ch-004", candidateId: "cand-4", title: "四候选", body: "第四章候选正文" },
      lock,
      clock,
    );
    let candBackup = "";
    await assert.rejects(
      () =>
        mergeChapters(
          workC,
          { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true },
          lock,
          clock,
          {
            beforeStep(step) {
              if (step === "remap_candidates") throw new Error("injected remap fault");
            },
          },
        ),
      (err) => {
        candBackup = String(err.data?.backupDir ?? "");
        return isAppError(err, "storage.io");
      },
    );
    await resumePendingMerge(workC, candBackup, lock, clock);
    assert.match(
      await fs.readFile(path.join(workC, "candidates", "ch-002", "cand-3.md"), "utf8"),
      /第三章候选正文/,
    );
    assert.match(
      await fs.readFile(path.join(workC, "candidates", "ch-003", "cand-4.md"), "utf8"),
      /第四章候选正文/,
    );

    // 场景 D：预提交阻断与场景 E：ch-1 vs ch-1-0 前缀碰撞隔离
    const workD = path.join(root, "book-precommit");
    await createWork(workD, { id: "book-precommit", title: "预提交阻断", grade: "standard" }, lock);
    await saveChapter(workD, { chapterId: "ch-001", title: "一", body: "原一" }, lock);
    await saveChapter(workD, { chapterId: "ch-002", title: "二", body: "原二" }, lock);
    const fakeBackup = path.join(workD, "history", "merge-999999-abc123");
    await fs.mkdir(path.join(fakeBackup, "chapters"), { recursive: true });
    await fs.writeFile(
      path.join(fakeBackup, "pending.json"),
      JSON.stringify({
        workPath: workD,
        backupDir: fakeBackup,
        keptChapterId: "ch-001",
        intentId: "chapter-merge-ch-001-999999",
        commitDone: false,
        keptAfterHash: "0000000000000000000000000000000000000000000000000000000000000000",
        removedIds: ["ch-002"],
        obsoleteIds: ["ch-002"],
        writtenIds: ["ch-001"],
        backedUpIds: ["ch-001", "ch-002"],
        renumbered: [],
        completedSteps: [],
        createdAt: clock.iso(),
      }),
    );
    await fs.writeFile(path.join(fakeBackup, "next-bible.json"), "{}");
    await assert.rejects(
      () => resumePendingMerge(workD, fakeBackup, lock, clock),
      (err) => isAppError(err, "storage.conflict"),
    );
    assert.equal((await readChapter(workD, "ch-002")).body, "原二");

    await saveChapter(workD, { chapterId: "ch-1", title: "甲", body: "初版" }, lock);
    await saveChapter(workD, { chapterId: "ch-1-0", title: "甲零", body: "甲零初版" }, lock);
    const c10 = await readChapter(workD, "ch-1-0");
    await saveChapter(
      workD,
      { chapterId: "ch-1-0", body: "甲零二版", expectedRevision: c10.meta.revision },
      lock,
    );
    for (let i = 0; i < 23; i += 1) {
      const c1 = await readChapter(workD, "ch-1");
      await saveChapter(
        workD,
        { chapterId: "ch-1", body: `第${i}版`, expectedRevision: c1.meta.revision },
        lock,
      );
    }
    const histFiles = await fs.readdir(path.join(workD, "history"));
    assert.ok(histFiles.some((f) => /^ch-1-0-\d{15}-/.test(f)));
    await assert.rejects(
      () => updateWorkSettings(workD, { publishedThrough: "第 30 章!!" }, lock),
      (err) => isAppError(err, "input.invalid"),
    );
    const ch10Hist = await listChapterHistory(workD, "ch-1-0");
    assert.equal(ch10Hist.length, 1);
    assert.equal(
      (await readChapterHistorySnapshot(workD, "ch-1-0", ch10Hist[0].fileName)).body,
      "甲零初版",
    );
    await assert.rejects(
      () => readChapterHistorySnapshot(workD, "ch-1", ch10Hist[0].fileName),
      (err) => isAppError(err, "input.invalid"),
    );
  });
});

test("合章重排中断后目标被另存，重复续尾均保留原稿和新稿", async () => {
  await withTempDir("zz-merge-interrupted-", async (root) => {
    const work = path.join(root, "book");
    await createWork(work, { id: "book", title: "合章恢复", grade: "standard" });
    for (const i of [1, 2, 3])
      await saveChapter(work, { chapterId: "ch-00" + i, title: "雨" + i, body: "原稿" + i });
    const file2 = path.join(work, "chapters", "ch-002.md");
    const rename = fs.rename;
    fs.rename = async (a, b) => {
      if (b === file2) throw Object.assign(new Error("模拟断写"), { code: "EIO" });
      return rename(a, b);
    };
    try {
      await assert.rejects(
        mergeChapters(work, { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true }),
      );
    } finally {
      fs.rename = rename;
    }
    const [pending] = await listPendingMerges(work);
    const old = await readChapter(work, "ch-002");
    await saveChapter(work, {
      chapterId: "ch-002",
      body: "中断后新稿",
      expectedRevision: old.meta.revision,
    });
    for (let i = 0; i < 2; i++) {
      await assert.rejects(rollbackPendingMerge(work, pending.backupDir), {
        code: "storage.conflict",
      });
      await assert.rejects(resumePendingMerge(work, pending.backupDir), {
        code: "storage.conflict",
      });
      assert.equal((await readChapter(work, "ch-002")).body.trim(), "中断后新稿");
      assert.equal((await readChapter(work, "ch-003")).body.trim(), "原稿3");
      assert.equal((await listPendingMerges(work)).length, 1);
    }
  });
});
