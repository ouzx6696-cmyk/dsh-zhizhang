import { title as sampleTitle, body as sampleBody, card } from "../../support/article-sample.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { systemClock as clock } from "@zhizhang/core/clock";
import { createLockService } from "@zhizhang/core/lock";
import { commands as fanqie } from "@zhizhang/fanqie";
import { createFanqieMcpServer } from "@zhizhang/fanqie/mcp";
import { commands as toutiao } from "@zhizhang/toutiao";
import { createWorkspaceService } from "../../../apps/desktop/src/main/services/workspace.ts";
import { withTempDir } from "../../support/fixtures.mjs";

test("构建清理的全部模式都保留 Web 工作区", async () => {
  await withTempDir("zz-clean-", async (root) => {
    const script = path.join(root, "scripts", "clean.mjs");
    await fs.mkdir(path.dirname(script));
    await fs.copyFile(new URL("../../../scripts/clean.mjs", import.meta.url), script);
    const marker = path.join(root, ".cache", "web-preview", "稿件.md");
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await fs.writeFile(marker, "原稿");
    for (const args of [[], ["--release"], ["--all"]]) {
      const cache = path.join(root, ".cache", "maintain");
      await fs.mkdir(cache);
      execFileSync(process.execPath, [script, ...args], { cwd: root });
      assert.equal(await fs.readFile(marker, "utf8"), "原稿");
      await assert.rejects(fs.stat(cache), { code: "ENOENT" });
    }
  });
});

test("工作区接管使旧实例只读，旧实例关闭不影响新租约", async () => {
  await withTempDir("zz-lease-", async (root) => {
    const service = () => createWorkspaceService({ locks: createLockService(clock), clock });
    const first = service(),
      second = service();
    await first.open(root);
    const occupied = await second.open(root);
    assert.ok(occupied.readonly);
    await second.takeOver(occupied.owner);
    assert.throws(() => first.assertWritable(), { code: "storage.locked" });
    assert.ok(first.status().readonly);
    await first.release();
    second.assertWritable();
    await second.release();
  });
});

test("外部等长改稿不能用原版本覆盖，保留正文前导空白", async () => {
  await withTempDir("zz-rev-", async (root) => {
    const work = path.join(root, "book");
    await fanqie.createWork(work, { id: "book", title: "测试", grade: "standard" });
    const chapterId = "ch-001";
    const body = "\n  雨停了";
    const doc = await fanqie.saveChapter(work, { chapterId, body });
    assert.equal((await fanqie.readChapter(work, chapterId)).body, body);
    const file = path.join(work, "chapters", chapterId + ".md");
    await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace("雨停了", "雪停了"));
    await assert.rejects(
      fanqie.saveChapter(work, { chapterId, expectedRevision: doc.meta.revision, body: "旧稿" }),
      { code: "storage.conflict" },
    );
    assert.match((await fanqie.readChapter(work, chapterId)).body, /雪停了/);
  });
});

test("MCP 列出资源和读取元信息均不创建索引", async () => {
  await withTempDir("zz-mcp-", async (root) => {
    const workPath = path.join(root, "book");
    await fanqie.createWork(workPath, { id: "book", title: "测试", grade: "standard" });
    await fs.writeFile(path.join(workPath, "chapters", "ch-001.md"), "原稿");
    const tree = async () => (await fs.readdir(workPath, { recursive: true })).sort();
    const before = await tree();
    const server = createFanqieMcpServer({ workPath });
    for (const method of ["resources/list", "resources/read"]) {
      const res = await server.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { uri: "zhizhang://work/meta" },
      });
      assert.ok(res.result);
      assert.match(JSON.stringify(res.result), /ch-001/);
      assert.deepEqual(await tree(), before);
    }
  });
});

test("头条仅标题新建保留标题，无正文不能验收", async () => {
  await withTempDir("zz-article-", async (root) => {
    const { articleDir } = await toutiao.createArticleCommand({
      root,
      genre: "长图文",
      driver: "故事型",
      title: "初始标题",
    });
    assert.equal((await toutiao.readArticleRowCommand(articleDir)).title, "初始标题");
    await toutiao.transitionArticleCommand({ articleDir, to: "待验收" });
    await assert.rejects(toutiao.transitionArticleCommand({ articleDir, to: "已验收" }), {
      code: "gate.denied",
    });
    await assert.rejects(fs.stat(path.join(articleDir, "交稿单.md")), { code: "ENOENT" });
  });
});

test("已排队的写命令在接管后不得提交", async () => {
  await withTempDir("zz-write-lease-", async (root) => {
    const locks = createLockService(clock);
    const { promise, resolve } = Promise.withResolvers();
    const delayed = {
      ...locks,
      async write(...args) {
        await promise;
        return locks.write(...args);
      },
    };
    const first = createWorkspaceService({ locks: delayed, clock });
    const second = createWorkspaceService({ locks: createLockService(clock), clock });
    await first.open(root);
    const occupied = await second.open(root);
    let submitted = false;
    const queued = first.withWriteLease(async () => {
      submitted = true;
    });
    await second.takeOver(occupied.owner);
    resolve();
    await assert.rejects(queued, { code: "storage.locked" });
    assert.equal(submitted, false);
    assert.equal(await second.withWriteLease(async () => "saved"), "saved");
    await second.release();
  });
});

test("采纳撤销只使用采纳后的版本，拒绝覆盖后续编辑和重复点击", async (t) => {
  const { desktop } = await import("../../../apps/desktop/src/renderer/state/desktop.js");
  const { desktopStore } = await import("../../../apps/desktop/src/renderer/state/store.js");
  const { undoAdoption } =
    await import("../../../apps/desktop/src/renderer/state/undo-adoption.js");
  t.after(() => desktopStore.set({ adoptedUndo: null }));
  await withTempDir("zz-undo-", async (root) => {
    const work = path.join(root, "book");
    const chapterId = "ch-001";
    await fanqie.createWork(work, { id: "book", title: "测试", grade: "standard" });
    const saved = await fanqie.saveChapter(work, { chapterId, body: "采纳后的正文" });
    const snapshot = {
      target: { mode: "fanqie", path: work },
      chapter: chapterId,
      title: "原稿",
      body: "原稿正文",
      afterRevision: saved.meta.revision,
    };
    desktopStore.set({ adoptedUndo: snapshot });
    const save = t.mock.method(desktop, "workbench", async (command, input) => {
      assert.equal(command, "fanqie.chapter.save");
      return fanqie.saveChapter(input.work, {
        chapterId: input.chapter,
        title: input.title,
        body: input.body,
        expectedRevision: input.base,
      });
    });
    const latest = await fanqie.saveChapter(work, {
      chapterId,
      body: "作者后来补入的内容",
      expectedRevision: saved.meta.revision,
    });
    await assert.rejects(undoAdoption(snapshot), { code: "storage.conflict" });
    assert.equal((await fanqie.readChapter(work, chapterId)).body, "作者后来补入的内容");
    const next = { ...snapshot, afterRevision: latest.meta.revision };
    desktopStore.set({ adoptedUndo: next });
    assert.equal(await undoAdoption(snapshot), false);
    assert.deepEqual(await Promise.all([undoAdoption(next), undoAdoption(next)]), [true, false]);
    assert.equal(save.mock.callCount(), 2);
    assert.equal((await fanqie.readChapter(work, chapterId)).body, "原稿正文");
    assert.equal(desktopStore.get().adoptedUndo, null);
  });
});

test("头条验收锁定来源原文与质检报告，变化后需重新验收", async () => {
  await withTempDir("zz-evidence-", async (root) => {
    const { articleDir } = await toutiao.createArticleCommand({
      root,
      genre: "微头条",
      driver: "账本型",
    });
    const title = sampleTitle,
      body = sampleBody;
    await fs.writeFile(path.join(articleDir, "card.json"), JSON.stringify(card));
    await toutiao.registerSourceCommand({
      articleDir,
      sourceId: "s1",
      kind: "paste",
      content: "一手材料",
    });
    const { revision } = await toutiao.saveDraftCommand({ articleDir, title, body });
    const accept = async () => {
      await toutiao.transitionArticleCommand({ articleDir, to: "待验收" });
      await toutiao.transitionArticleCommand({
        articleDir,
        to: "已验收",
        expectedRevision: revision,
      });
    };
    const deliver = () =>
      toutiao.deliverArticleCommand({ articleDir, title, body, expectedRevision: revision });
    await accept();
    await fs.writeFile(path.join(articleDir, "sources", "s1.txt"), "二手材料");
    await assert.rejects(deliver(), { code: "storage.conflict" });
    await accept();
    await fs.writeFile(path.join(articleDir, "qa-report.json"), '{"overall":90}');
    await assert.rejects(deliver(), { code: "storage.conflict" });
    await assert.rejects(fs.stat(path.join(articleDir, "交稿单.md")), { code: "ENOENT" });
    await accept();
    assert.equal((await deliver()).status, "已交稿");
  });
});

test("交稿前自动质检、立项卡门禁和台账中断恢复", async () => {
  await withTempDir("zz-ledger-", async (root) => {
    const { articleDir } = await toutiao.createArticleCommand({
      root,
      genre: "微头条",
      driver: "账本型",
    });
    const title = sampleTitle,
      body = sampleBody;
    const first = await toutiao.saveDraftCommand({ articleDir, title, body: "字数不够" });
    const accept = (expectedRevision) =>
      toutiao.transitionArticleCommand({ articleDir, to: "已验收", expectedRevision });
    await toutiao.transitionArticleCommand({ articleDir, to: "待验收" });
    await assert.rejects(accept(first.revision), { code: "gate.denied" });
    const { revision } = await toutiao.saveDraftCommand({
      articleDir,
      title,
      body,
      revision: first.revision,
    });
    await accept(revision);
    const deliver = () =>
      toutiao.deliverArticleCommand({ articleDir, title, body, expectedRevision: revision });
    await assert.rejects(deliver(), { code: "gate.denied" });
    await fs.writeFile(path.join(articleDir, "card.json"), JSON.stringify(card));
    await toutiao.transitionArticleCommand({ articleDir, to: "待验收" });
    await accept(revision);
    const ledger = path.join(root, "ledger.csv");
    const rename = fs.rename;
    fs.rename = async (a, b) => {
      if (b === ledger) throw Object.assign(new Error("模拟断写"), { code: "EIO" });
      return rename(a, b);
    };
    try {
      await assert.rejects(deliver());
    } finally {
      fs.rename = rename;
    }
    const status = async () =>
      JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8")).status;
    assert.equal(await status(), "已验收");
    await assert.rejects(deliver(), { code: "storage.conflict" });
    assert.deepEqual((await toutiao.recoverArticleWrites(articleDir)).resumed, ["delivery"]);
    assert.deepEqual((await toutiao.recoverArticleWrites(articleDir)).resumed, []);
    assert.equal(await status(), "已交稿");
    assert.equal((await deliver()).status, "已交稿");
    assert.equal((await fs.readFile(ledger, "utf8")).trim().split("\n").length, 2);
  });
});

test("同路径重开工作区也拒绝上一轮后台任务的写入", async () => {
  await withTempDir("zz-stale-", async (root) => {
    const service = createWorkspaceService({ locks: createLockService(clock), clock });
    await service.open(root);
    const delayed = service.captureWriteLease();
    await service.release();
    await service.open(root);
    try {
      await assert.rejects(
        delayed(async () => assert.fail("旧任务被执行")),
        { code: "storage.locked" },
      );
      assert.equal(await service.captureWriteLease()(async () => true), true);
    } finally {
      await service.release();
    }
  });
});

test("旧版章节只读不迁移，外部等长替换并复原时间戳后索引和保存均识别新稿", async () => {
  await withTempDir("zz-legacy-", async (root) => {
    const work = path.join(root, "book");
    await fanqie.createWork(work, { id: "legacy", title: "旧版样本", grade: "standard" });
    const chapterId = "ch-001",
      file = path.join(work, "chapters", chapterId + ".md");
    const raw =
      '<!-- zhizhang:meta\n{"id":"ch-001","title":"冬日","revision":"rev-old","status":"drafted"}\n-->\n雪落';
    await fs.writeFile(file, raw);
    await fs.utimes(file, 1700000000, 1700000000);
    const [before] = await fanqie.listChapters(work);
    assert.equal(await fs.readFile(file, "utf8"), raw);
    const next = raw.replace("雪落", "风起");
    await fs.writeFile(file + ".tmp", next);
    await fs.utimes(file + ".tmp", 1700000000, 1700000000);
    await fs.rename(file + ".tmp", file);
    const [after] = await fanqie.listChapters(work);
    assert.notEqual(before.revision, after.revision);
    await assert.rejects(
      fanqie.saveChapter(work, { chapterId, expectedRevision: before.revision, body: "旧稿" }),
      { code: "storage.conflict" },
    );
    assert.equal(await fs.readFile(file, "utf8"), next);
  });
});
