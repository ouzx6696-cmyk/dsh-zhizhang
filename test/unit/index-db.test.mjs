import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { commands, createBibleStore } = await importTs("packages/fanqie/src/index.ts");
const { createWork, listChapters, proposeBibleOps, saveChapter, traceBibleEntity } = commands;
const desk = await importBundle("test/support/desktop-entry.ts");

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
        `---\nid: ${id}\ntitle: 第${i}章\nstatus: drafted\nrevision: rev-${String(i).padStart(4, "0")}\n---\n\n${body}\n`,
        "utf8",
      );
    }

    const firstRows = await listChapters(workPath);
    assert.equal(firstRows.length, 1000);
    assert.equal(firstRows[0].id, "ch-0001");
    assert.equal(firstRows[999].id, "ch-1000");

    const sqlitePath = path.join(workPath, ".zhizhang", "index.sqlite");
    assert.ok(await fs.stat(sqlitePath));

    const secondRows = await listChapters(workPath);
    assert.equal(secondRows.length, 1000);

    // 同字节长度覆盖写也立即刷新索引
    const prevDoc1 = await saveChapter(
      workPath,
      { chapterId: "ch-0001", body: "甲乙丙丁", title: "第1章" },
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

    // FTS5 精确命中含“玄铁重剑”的第 777 章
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

    // 破坏 SQLite 文件后自动重建且不丢章节
    await fs.writeFile(sqlitePath, "corrupt-not-sqlite-binary", "utf8");
    const rebuiltRows = await listChapters(workPath);
    assert.equal(rebuiltRows.length, 1000);
  });
});

test("state.sqlite 正确索引 V4.0 PI 树状 ConversationStore 并保持分支切换与消息计数同步", async () => {
  await withTempDir("zz-statedb-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const sessionsRoot = path.join(dir, "sessions");
    const target = { mode: "fanqie", path: path.join(dir, "w1") };

    const convStore = desk.createConversationStore(sessionsRoot, clock);
    const conv = await convStore.create(target);
    conv.title = "首轮讨论";
    desk.appendMessage(conv, { role: "user", id: "u1", text: "你好", at: 1 });
    desk.appendMessage(conv, {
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

    // PI 树状分支：从 u1 分叉，保存后重载仍完整保留分支
    desk.forkAtMessage(conv, "u1", "备选方向", 3);
    desk.appendMessage(conv, {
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
      desk.activeMessages(reloaded).map((m) => m.id),
      ["u1", "a2"],
    );

    // v5.1：state.sqlite 损坏时改名隔离保留取证副本而非静默删库
    const stateDbPath = path.join(dir, "state.sqlite");
    const { closeAllIndexDbs } = await importTs("packages/core/src/index-db/sqlite-helpers.ts");
    closeAllIndexDbs();
    await fs.writeFile(stateDbPath, "NOT A VALID SQLITE DATABASE", "utf8");
    const afterCorrupt = await convStore.list(target);
    assert.deepEqual(afterCorrupt, []);
    const dirFiles = await fs.readdir(dir);
    assert.ok(
      dirFiles.some((f) => f.startsWith("state.sqlite.corrupt.")),
      "corrupt state.sqlite must be quarantined instead of deleted",
    );
  });
});
