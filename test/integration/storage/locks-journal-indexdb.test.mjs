import { DatabaseSync } from "node:sqlite";
import { mapFiles } from "@zhizhang/core/fs";
import { serializeChapterMarkdown } from "../../../packages/fanqie/src/domain/chapter.ts";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activeMessages,
  appendMessage,
  createConversationStore,
  forkAtMessage,
} from "@zhizhang/agent";
import { isAppError } from "@zhizhang/core/errors";
import { atomicWrite, sha256 } from "@zhizhang/core/fs";
import {
  closeAllIndexDbs,
  listConversationMetas,
  readConversationPayload,
  saveConversationRecord,
} from "@zhizhang/core/index-db";
import { commitIntent, replayIntents, verifyBeforeHash } from "@zhizhang/core/journal";
import { createLockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { commands as fanqieCommands, createBibleStore } from "@zhizhang/fanqie";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";

const { createWork, listChapters, proposeBibleOps, saveChapter, traceBibleEntity } = fanqieCommands;

test("LockService supports re-entrant write locks, key serialization, leases, and stale lock cleanup", async () => {
  const manualClock = createFakeClock(1000, { autoAdvance: false });
  let woke = false;
  const sleeping = manualClock.sleep(500).then(() => {
    woke = true;
  });
  await Promise.resolve();
  assert.equal(woke, false);
  manualClock.advance(500);
  await sleeping;
  assert.equal(woke, true);

  await withTempDir("zhizhang-lock-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const resource = { kind: "work", path: path.join(dir, "novel") };

    const result = await lock.write(resource, async () =>
      lock.write(resource, async () => "reentrant-ok"),
    );
    assert.equal(result, "reentrant-ok");

    await fs.mkdir(path.join(dir, ".zhizhang-lock-work-novel"), { recursive: true });
    await assert.rejects(
      () => lock.write(resource, async () => "never", { wait: 150 }),
      (err) => isAppError(err, "storage.locked"),
    );

    const otherKind = await lock.write(
      { kind: "article", path: path.join(dir, "novel") },
      async () => "isolated-ok",
    );
    assert.equal(otherKind, "isolated-ok");
  });

  const lock = createLockService(createFakeClock());
  const order = [];
  const p1 = lock
    .serial("work-1", async () => {
      order.push("1-start");
      await Promise.resolve();
      order.push("1-end");
      throw new Error("boom");
    })
    .catch(() => "caught");
  const p2 = lock.serial("work-1", async () => {
    order.push("2");
    return "ok";
  });
  assert.deepEqual(await Promise.all([p1, p2]), ["caught", "ok"]);
  assert.deepEqual(order, ["1-start", "1-end", "2"]);

  await withTempDir("zhizhang-stale-", async (dir) => {
    const clock = createFakeClock();
    const svc = createLockService(clock);
    const lease = await svc.lease(dir);
    assert.equal(lease.root, dir);
    await assert.rejects(svc.lease(dir), (err) => isAppError(err, "storage.locked"));
    const replacement = await svc.lease(dir, lease.owner);
    await lease.release();
    const owner = JSON.parse(await fs.readFile(path.join(dir, ".zhizhang", "lease.json"), "utf8"));
    assert.equal(owner.owner, replacement.owner);
    await replacement.release();

    const staleDir = path.join(dir, ".zhizhang-lock-work");
    await fs.mkdir(staleDir, { recursive: true });
    await fs.writeFile(
      path.join(staleDir, "owner.json"),
      JSON.stringify({
        owner: `${os.hostname()}:999999`,
        pid: 999999,
        host: os.hostname(),
        acquiredAt: clock.iso(),
      }),
      "utf8",
    );
    const stale = await svc.inspectStale(dir);
    assert.equal(stale.length, 1);
    await assert.rejects(
      () => svc.clearStale(stale[0], { confirmedByAuthor: false, at: clock.iso() }, [dir]),
      (err) => isAppError(err, "gate.denied"),
    );
    await svc.clearStale(stale[0], { confirmedByAuthor: true, at: clock.iso() }, [dir]);
    assert.deepEqual(await svc.inspectStale(dir), []);
  });
});

test("atomicWrite, commitIntent, and replayIntents enforce conflict checks and sandbox isolation", async () => {
  await withTempDir("zhizhang-intent-", async (dir) => {
    const lock = createLockService(createFakeClock());
    const nested = path.join(dir, "nested", "chapter.md");
    await atomicWrite(nested, "第一章内容");
    assert.equal(await fs.readFile(nested, "utf8"), "第一章内容");
    assert.deepEqual(await fs.readdir(path.dirname(nested)), ["chapter.md"]);

    const journalDir = path.join(dir, "journal");
    const target = path.join(dir, "ch01.md");
    await atomicWrite(target, "v1");
    const beforeHash = sha256("v1");
    assert.equal(await verifyBeforeHash(target, beforeHash), true);

    await commitIntent(
      journalDir,
      {
        format: FORMAT_VERSION,
        id: "intent-1",
        writes: [{ path: target, beforeHash, after: "v2" }],
        meta: { op: "save" },
      },
      lock,
      { kind: "work", path: dir },
    );
    assert.equal(await fs.readFile(target, "utf8"), "v2");
    assert.deepEqual(await fs.readdir(journalDir), []);

    await assert.rejects(
      () =>
        commitIntent(
          journalDir,
          {
            format: FORMAT_VERSION,
            id: "intent-stale",
            writes: [{ path: target, beforeHash, after: "v3" }],
            meta: {},
          },
          lock,
          { kind: "work", path: dir },
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    assert.equal(await fs.readFile(target, "utf8"), "v2");
  });

  await withTempDir("zhizhang-replay-", async (dir) => {
    const outsideFile = path.join(os.tmpdir(), `zz-escape-${Date.now()}.md`);
    try {
      const lock = createLockService(createFakeClock());
      const journalDir = path.join(dir, "journal");
      await fs.mkdir(journalDir, { recursive: true });

      const safeFile = path.join(dir, "safe.md");
      await atomicWrite(safeFile, "old");
      await atomicWrite(
        path.join(journalDir, "ok.json"),
        JSON.stringify({
          format: FORMAT_VERSION,
          id: "ok",
          writes: [{ path: safeFile, beforeHash: sha256("old"), after: "new" }],
          meta: {},
        }),
      );
      const conflictFile = path.join(dir, "conflict.md");
      await atomicWrite(conflictFile, "edited-externally");
      await atomicWrite(
        path.join(journalDir, "bad.json"),
        JSON.stringify({
          format: FORMAT_VERSION,
          id: "bad",
          writes: [{ path: conflictFile, beforeHash: sha256("original"), after: "new" }],
          meta: {},
        }),
      );
      await atomicWrite(
        path.join(journalDir, "escape.json"),
        JSON.stringify({
          format: FORMAT_VERSION,
          id: "escape",
          writes: [{ path: outsideFile, beforeHash: null, after: "pwned" }],
          meta: {},
        }),
      );

      const res = await replayIntents(journalDir, {
        allowedRoots: [dir],
        lock,
        resource: { kind: "work", path: dir },
      });
      assert.deepEqual(res.resumed, ["ok"]);
      assert.deepEqual(res.conflicts.sort(), ["bad", "escape"]);
      assert.equal(await fs.readFile(safeFile, "utf8"), "new");
      await assert.rejects(() => fs.access(outsideFile));
    } finally {
      await fs.rm(outsideFile, { force: true });
    }
  });
});

test("1000 章工作区走 SQLite 索引、同字节更新不陈旧、损坏自愈且 FTS5 命中中文长词", async () => {
  await withTempDir("zz-indexdb-1k-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const lock = createLockService(clock);
    const workPath = path.join(dir, "big-book");
    await createWork(workPath, { id: "w-1k", title: "千章长篇", grade: "economy" }, lock, clock);

    const chaptersDir = path.join(workPath, "chapters");
    for (let i = 1; i <= 1000; i++) {
      const id = `ch-${String(i).padStart(4, "0")}`;
      const body =
        i === 777
          ? "林川在寒潭边拔出玄铁重剑，剑气劈开迷雾。"
          : `这是第${i}章的正文内容，林川继续在风雪里赶路。`;
      await fs.writeFile(
        path.join(chaptersDir, `${id}.md`),
        serializeChapterMarkdown({
          meta: {
            id,
            title: `第${i}章`,
            status: "drafted",
            revision: `rev-${String(i).padStart(4, "0")}`,
          },
          body,
        }),
        "utf8",
      );
    }

    const firstRows = await listChapters(workPath);
    assert.equal(firstRows.length, 1000);
    assert.match(firstRows[0].revision, /^rev-v6-[0-9a-f]{24}$/);
    assert.equal(firstRows[0].title, "第1章");
    assert.equal(firstRows[0].status, "drafted");
    assert.equal(firstRows[0].id, "ch-0001");
    assert.equal(firstRows[999].id, "ch-1000");

    const sqlitePath = path.join(workPath, ".zhizhang", "index.sqlite");
    assert.ok(await fs.stat(sqlitePath));
    assert.equal((await listChapters(workPath)).length, 1000);

    await assert.rejects(saveChapter(workPath, { chapterId: "ch-0001", body: "未带版本" }, lock), {
      code: "input.invalid",
    });
    const prevDoc1 = await saveChapter(
      workPath,
      {
        chapterId: "ch-0001",
        expectedRevision: firstRows[0].revision,
        body: "甲乙丙丁",
        title: "第1章",
      },
      lock,
    );
    await saveChapter(
      workPath,
      {
        chapterId: "ch-0001",
        expectedRevision: prevDoc1.meta.revision,
        body: "戊己庚辛",
        title: "第1章",
      },
      lock,
    );
    const afterSameSize = await listChapters(workPath);
    assert.notEqual(afterSameSize[0].revision, prevDoc1.meta.revision);

    const pending = await proposeBibleOps(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "e-sword",
            kind: "item",
            name: "玄铁重剑",
            aliases: [],
            summary: "神兵",
            locked: [],
            provenance: { source: "author", at: clock.iso() },
          },
        },
      ],
      { source: "author", at: clock.iso() },
      lock,
    );
    await createBibleStore(lock, clock).decide(workPath, pending[0].id, "accept");
    const trace = await traceBibleEntity(workPath, "玄铁重剑", { includeBody: true }, lock);
    assert.equal(
      trace.events.some((ev) => ev.source === "body" && ev.chapterId === "ch-0777"),
      true,
    );

    await fs.writeFile(sqlitePath, "corrupt-not-sqlite-binary", "utf8");
    const rebuiltRows = await listChapters(workPath);
    assert.equal(rebuiltRows.length, 1000);
  });
});

test("state.sqlite 正确索引 PI 树状 ConversationStore、隔离作品主键并在损坏时改名隔离", async () => {
  await withTempDir("zz-statedb-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const sessionsRoot = path.join(dir, "sessions");
    const target = { mode: "fanqie", path: path.join(dir, "w1") };

    const convStore = createConversationStore(sessionsRoot, clock);
    const conv = await convStore.create(target);
    conv.title = "首轮讨论";
    appendMessage(conv, { role: "user", id: "u1", text: "你好", at: 1 });
    appendMessage(conv, {
      role: "assistant",
      id: "a1",
      text: "你好，准备写哪章？",
      toolCalls: [],
      at: 2,
    });
    await convStore.save(conv);

    const list = await convStore.list(target);
    assert.equal(list.length, 1);
    assert.equal(list[0].title, "首轮讨论");
    assert.equal(list[0].messages, 1);
    assert.equal(list[0].current, true);

    forkAtMessage(conv, "u1", "备选方向", 3);
    appendMessage(conv, {
      role: "assistant",
      id: "a2",
      text: "换一个悬疑切入点",
      toolCalls: [],
      at: 4,
    });
    await convStore.save(conv);
    const reloaded = await convStore.open(target, conv.id);
    assert.ok(reloaded);
    assert.equal(reloaded.activeLeafId, "a2");
    assert.ok(reloaded.branches.some((b) => b.label === "备选方向"));
    assert.deepEqual(
      activeMessages(reloaded).map((m) => m.id),
      ["u1", "a2"],
    );

    const stateDbPath = path.join(dir, "state.sqlite");
    closeAllIndexDbs();
    await fs.writeFile(stateDbPath, "NOT A VALID SQLITE DATABASE", "utf8");
    assert.deepEqual(await convStore.list(target), []);
    const dirFiles = await fs.readdir(dir);
    assert.ok(
      dirFiles.some((f) => f.startsWith("state.sqlite.corrupt.")),
      "corrupt state.sqlite must be quarantined instead of deleted",
    );
  });

  await withTempDir("zz-index-iso-", async (dir) => {
    const work = path.join(dir, "work");
    await fs.mkdir(path.join(work, "chapters"), { recursive: true });
    await fs.writeFile(
      path.join(work, "chapters", "ch-001.md"),
      "# 第一章 开局\n\n测试正文。",
      "utf8",
    );
    const readonlyRows = await listChapters(work, { readonly: true });
    assert.equal(readonlyRows.length, 1);
    const sqliteExists = await fs
      .access(path.join(work, ".zhizhang", "index.sqlite"))
      .then(() => true)
      .catch(() => false);
    assert.equal(sqliteExists, false, "readonly 扫描不得创建 .zhizhang/index.sqlite");

    const dbPath = path.join(dir, "state-index.sqlite");
    saveConversationRecord(dbPath, {
      id: "shared",
      targetKey: "fanqie-a",
      title: "作品A会话",
      updated: "2026-12-01T00:00:00Z",
      userMessages: 2,
      payload: '{"id":"shared","side":"A"}',
    });
    saveConversationRecord(dbPath, {
      id: "shared",
      targetKey: "fanqie-b",
      title: "作品B会话",
      updated: "2026-12-01T00:00:00Z",
      userMessages: 3,
      payload: '{"id":"shared","side":"B"}',
    });

    assert.equal(listConversationMetas(dbPath, "fanqie-a")[0].title, "作品A会话");
    assert.equal(listConversationMetas(dbPath, "fanqie-b")[0].title, "作品B会话");
    assert.equal(
      readConversationPayload(dbPath, "fanqie-a", "shared"),
      '{"id":"shared","side":"A"}',
    );
    assert.equal(
      readConversationPayload(dbPath, "fanqie-b", "shared"),
      '{"id":"shared","side":"B"}',
    );
  });
});

test("只读章节元数据隔离、外部等长改稿及增删不写盘", async () => {
  await withTempDir("zz-ro-", async (root) => {
    const dir = path.join(root, "chapters");
    await fs.mkdir(dir);
    const file = path.join(dir, "ch-001.md");
    const write = async (revision) =>
      fs.writeFile(
        file,
        serializeChapterMarkdown({
          meta: { id: "ch-001", title: "开篇", status: "drafting", revision },
          body: "正文" + revision,
        }),
      );
    const list = () => listChapters(root, { readonly: true });
    await write("rev-a");
    const rows = await list();
    rows[0].title = "污染";
    assert.equal((await list())[0].title, "开篇");
    await write("rev-b");
    await fs.utimes(file, 1700000000, 1700000000);
    assert.notEqual((await list())[0].revision, rows[0].revision);
    await fs.writeFile(path.join(dir, "ch-002.md"), "续篇");
    assert.equal((await list()).length, 2);
    await fs.unlink(file);
    assert.deepEqual(
      (await list()).map((r) => r.id),
      ["ch-002"],
    );
    assert.deepEqual(await fs.readdir(root), ["chapters"]);
  });
});

test("文件读取限制并发、保持输入顺序并传播失败", async () => {
  let active = 0,
    peak = 0;
  const values = Array.from({ length: 47 }, (_, i) => i);
  const result = await mapFiles(values, async (i) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, i % 3));
    active--;
    return i;
  });
  assert.deepEqual(result, values);
  assert.equal(peak, 16);
  await assert.rejects(
    mapFiles(values, async () => {
      throw new Error("read failed");
    }),
    /read failed/,
  );
  assert.deepEqual(await mapFiles([], async (i) => i), []);
});

test("会话快照完全相同跳过更新，同时间戳内容及元数据变更仍持久化", async () => {
  await withTempDir("zz-save-", async (root) => {
    const db = path.join(root, "state.sqlite");
    const record = {
      id: "session",
      targetKey: "work",
      title: "标题",
      updated: "2026",
      userMessages: 1,
      payload: "{}",
    };
    saveConversationRecord(db, record);
    const observer = new DatabaseSync(db);
    try {
      observer.exec(
        "CREATE TABLE writes (id TEXT); CREATE TRIGGER watch AFTER UPDATE ON conversations BEGIN INSERT INTO writes VALUES(new.id); END;",
      );
      saveConversationRecord(db, record);
      assert.equal(observer.prepare("SELECT count(*) AS n FROM writes").get().n, 0);
      saveConversationRecord(db, { ...record, payload: '{"v":1}' });
      saveConversationRecord(db, { ...record, payload: '{"v":1}', archived: true });
      assert.equal(observer.prepare("SELECT count(*) AS n FROM writes").get().n, 2);
      assert.equal(readConversationPayload(db, "work", "session"), '{"v":1}');
    } finally {
      observer.close();
      closeAllIndexDbs();
    }
  });
});
