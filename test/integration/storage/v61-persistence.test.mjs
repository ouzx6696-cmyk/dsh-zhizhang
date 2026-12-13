import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { sha256 } from "@zhizhang/core/fs";
import {
  closeIndexDb,
  getCurrentConversationId,
  readConversationPayload,
  saveConversationRecord,
  removeChapterIndexEntries,
  searchChapterIndex,
} from "@zhizhang/core/index-db";
import { replayIntents } from "@zhizhang/core/journal";
import { FORMAT_VERSION, WORKSPACE_META_DIR } from "@zhizhang/core/paths";
import { commands as books } from "@zhizhang/fanqie";
import { commands as articles } from "@zhizhang/toutiao";
import { createStorageHealth } from "../../../apps/desktop/src/main/services/storage-health.ts";
import { listTargets } from "../../../apps/desktop/src/main/services/targets.ts";
import { parseChapterForIndex } from "../../../packages/fanqie/src/commands/chapter.ts";
import {
  changedDuringInspection,
  inspectWorkCommand,
} from "../../../packages/fanqie/src/commands/inspect.ts";
import { withTempDir } from "../../support/fixtures.mjs";

const makeBook = (root, id, title = id) => books.createWork(path.join(root, id), { id, title });
const makeArticle = (root, title) =>
  articles.createArticleCommand({ root, id: "same", genre: "长图文", driver: "故事型", title });
const legacy = (root, title, source) =>
  books.importLegacyWork({
    worksRoot: root,
    workId: "same",
    title,
    sourceKind: "single_txt",
    sourcePath: path.join(root, title + ".txt"),
    sourceBytes: Buffer.from(source),
  });
const makeChapter = (work, chapterId, body) =>
  books.saveChapter(work, { chapterId, body, title: "归航", createOnly: true });
const chapter = (work, id) => path.join(work, "chapters", id + ".md");
const indexPath = (work) => path.join(work, WORKSPACE_META_DIR, "index.sqlite");
const ioError = () => Object.assign(new Error("synthetic EIO"), { code: "EIO" });

function faultOnce(t, name, match) {
  const original = fs[name];
  let pending = true;
  t.mock.method(fs, name, async (...args) => {
    if (pending && match(...args)) {
      pending = false;
      throw ioError();
    }
    return original(...args);
  });
}

async function compete(tasks, expected) {
  const results = await Promise.allSettled(tasks);
  assert.deepEqual(
    results.filter((r) => r.status === "rejected").map((r) => r.reason.code),
    [expected],
  );
  const winner = results.findIndex((r) => r.status === "fulfilled");
  assert.notEqual(winner, -1);
  return winner;
}

test("V6.1 并发同路径建书、建文章仅一个成功；拒绝覆盖未发布目录", async () => {
  await withTempDir("zz-reserve-", async (root) => {
    const titles = ["春潮", "故园"];
    const winner = await compete(
      titles.map((title) => makeBook(root, "novel", title)),
      "input.invalid",
    );
    assert.equal((await books.getWork(path.join(root, "novel"))).title, titles[winner]);
    const article = await compete(
      titles.map((title) => makeArticle(root, title)),
      "storage.conflict",
    );
    assert.equal(
      (await articles.readArticleRowCommand(path.join(root, "same"))).title,
      titles[article],
    );
    const unclaimed = path.join(root, "incomplete");
    await fs.mkdir(unclaimed);
    const original = path.join(unclaimed, "original.md");
    await fs.writeFile(original, "旧稿原文");
    await assert.rejects(makeBook(root, "incomplete"), { code: "input.invalid" });
    assert.equal(await fs.readFile(original, "utf8"), "旧稿原文");
    assert.deepEqual(await fs.readdir(unclaimed), ["original.md"]);
  });
});

test("V6.1 两次旧稿接管不混稿，清单与章节先于 work.json 发布", async (t) => {
  await withTempDir("zz-import-", async (root) => {
    const titles = ["春潮", "故园"];
    const sources = ["第1章 归来\n甲迎着风。\n第2章 清晨\n甲早起。", "第1章 清晨\n乙落下笔。"];
    const dest = path.join(root, "same");
    const rename = fs.rename;
    const published = [];
    t.mock.method(fs, "rename", async (from, to) => {
      if (to === path.join(dest, "work.json")) {
        const raw = JSON.parse(await fs.readFile(from, "utf8"));
        published.push({
          title: raw.title,
          chapters: await fs.readdir(path.join(dest, "chapters")),
        });
      }
      return rename(from, to);
    });
    const winner = await compete(
      sources.map((source, i) => legacy(root, titles[i], source)),
      "input.invalid",
    );
    const ids = winner === 0 ? ["C001", "C002"] : ["C001"];
    assert.equal((await books.getWork(dest)).title, titles[winner]);
    assert.deepEqual(
      (await books.listChapters(dest)).map((c) => c.id),
      ids,
    );
    assert.deepEqual(
      published.map((entry) => entry.title),
      [titles[winner]],
    );
    assert.deepEqual(
      published[0].chapters.sort(),
      ids.map((id) => id + ".md"),
    );
    for (const id of ids) {
      const { body } = await books.readChapter(dest, id);
      assert.ok(body.includes(winner === 0 ? "甲" : "乙"));
      assert.ok(!body.includes(winner === 0 ? "乙" : "甲"));
    }
  });
});

test("V6.1 同一作品并发新建与接管要么空白，要么全部导入", async () => {
  await withTempDir("zz-mixed-", async (root) => {
    const winner = await compete(
      [makeBook(root, "same", "新作"), legacy(root, "旧稿", "第1章 归来\n甲迎着风。")],
      "input.invalid",
    );
    const work = path.join(root, "same");
    assert.equal((await books.getWork(work)).title, winner === 0 ? "新作" : "旧稿");
    assert.equal((await books.listChapters(work)).length, winner);
  });
});

for (const kind of ["work", "article", "import"]) {
  test("V6.1 " + kind + " 初始化失败保留现场，正式目录不留半成品且可重试", async (t) => {
    await withTempDir("zz-rollback-", async (root) => {
      const create = () =>
        kind === "work"
          ? makeBook(root, "same")
          : kind === "article"
            ? makeArticle(root, "文章")
            : legacy(root, "旧稿", "第1章 到达\n甲登上了船。");
      const rejected =
        kind === "work"
          ? "structure.json"
          : kind === "article"
            ? "meta.json"
            : "import-manifest.json";
      faultOnce(t, "rename", (_, to) => path.basename(to) === rejected);
      let retained;
      await assert.rejects(create(), (err) => {
        retained = err.data?.retainedAt;
        return err.code === "storage.io";
      });
      assert.equal(path.dirname(retained), root);
      assert.match(path.basename(retained), /^\.zhizhang-incomplete-/);
      assert.ok((await fs.stat(retained)).isDirectory());
      await assert.rejects(fs.stat(path.join(root, "same")), { code: "ENOENT" });
      assert.deepEqual(await books.listWorks(root), []);
      assert.deepEqual((await articles.listArticleRowsCommand(root)).rows, []);
      await create();
      const published = path.join(root, "same", kind === "article" ? "meta.json" : "work.json");
      assert.equal(JSON.parse(await fs.readFile(published, "utf8")).id, "same");
    });
  });
}

test("V6.1 可重试日志：目录、意图、目标与写入故障不误隔离，也不重复写入", async (t) => {
  await withTempDir("zz-replay-", async (root) => {
    const journal = path.join(root, ".journal");
    await fs.mkdir(journal);
    const one = path.join(root, "first.md"),
      two = path.join(root, "second.md");
    await fs.writeFile(one, "原文");
    const file = path.join(journal, "item.json");
    const payload = JSON.stringify({
      format: FORMAT_VERSION,
      id: "item",
      meta: {},
      writes: [
        { path: one, beforeHash: sha256("原文"), after: "新文" },
        { path: two, beforeHash: null, after: "另文" },
      ],
    });
    await fs.writeFile(file, payload);
    const count = [];
    const rename = fs.rename;
    t.mock.method(fs, "rename", async (from, to) => {
      if (to === one) count.push(to);
      return rename(from, to);
    });
    for (const [method, match] of [
      ["readdir", (p) => p === journal],
      ["readFile", (p) => p === file],
      ["lstat", (p) => p === two],
      ["readFile", (p) => p === two],
      ["rename", (_, to) => to === two],
    ]) {
      faultOnce(t, method, match);
      await assert.rejects(replayIntents(journal), { code: "storage.io" });
      assert.equal(await fs.readFile(file, "utf8"), payload);
      assert.deepEqual(await fs.readdir(journal), ["item.json"]);
    }
    assert.deepEqual(await replayIntents(journal), { resumed: ["item"], conflicts: [] });
    assert.deepEqual(await replayIntents(journal), { resumed: [], conflicts: [] });
    assert.equal(await fs.readFile(one, "utf8"), "新文");
    assert.equal(await fs.readFile(two, "utf8"), "另文");
    assert.equal(count.length, 1);
  });
});

test("V6.1 暂时无法读取的章节不丢索引；书架区分失败、真空书和其他正常书", async (t) => {
  await withTempDir("zz-list-", async (root) => {
    const fanqie = path.join(root, "books"),
      toutiao = path.join(root, "articles");
    await fs.mkdir(fanqie);
    await fs.mkdir(toutiao);
    for (const id of ["bad", "ok", "empty"]) {
      await makeBook(fanqie, id);
      if (id !== "empty") await makeChapter(path.join(fanqie, id), "C001", "渡船归来。");
    }
    const bad = path.join(fanqie, "bad"),
      file = chapter(bad, "C001");
    assert.equal((await books.listChapters(bad)).length, 1);
    for (const readonly of [false, true]) {
      faultOnce(t, "stat", (p) => p === file);
      await assert.rejects(books.listChapters(bad, { readonly }), { code: "storage.io" });
    }
    const db = new DatabaseSync(indexPath(bad), { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS n FROM chapter_meta").get().n, 1);
    } finally {
      db.close();
    }
    faultOnce(t, "stat", (p) => p === file);
    const byTitle = new Map(
      (await listTargets({ fanqie, toutiao })).map((item) => [item.label, item]),
    );
    assert.equal(byTitle.get("bad").chapterCount, undefined);
    assert.equal(byTitle.get("bad").wordCount, undefined);
    assert.equal(byTitle.get("empty").chapterCount, 0);
    assert.equal(byTitle.get("ok").chapterCount, 1);
    assert.equal((await books.listChapters(bad)).length, 1);
    faultOnce(t, "readdir", (p) => p === fanqie);
    await assert.rejects(listTargets({ fanqie, toutiao }), { code: "storage.io" });
    await fs.appendFile(file, "新文。");
    faultOnce(t, "readFile", (p) => p === file);
    await assert.rejects(books.listChapters(bad), { code: "storage.io" });
    assert.equal((await books.listChapters(bad)).length, 1);
  });
});

test("V6.1 草稿目录或最新文件暂时读失败时不得冒充空稿或返回旧稿", async (t) => {
  await withTempDir("zz-draft-", async (root) => {
    const { articleDir } = await makeArticle(root, "标题");
    const dir = path.join(articleDir, "drafts");
    const latest = path.join(dir, "b.md");
    await fs.writeFile(path.join(dir, "a.md"), "旧稿");
    await fs.writeFile(latest, "新稿");
    faultOnce(t, "readdir", (p) => p === dir);
    await assert.rejects(articles.readDraftCommand(articleDir), { code: "storage.io" });
    faultOnce(t, "stat", (p) => p === latest);
    await assert.rejects(articles.readDraftCommand(articleDir), { code: "storage.io" });
    assert.equal((await articles.readDraftCommand(articleDir)).body, "新稿");
  });
});

test("V6.1 小范围质检只二次读取选中的章，过滤诊断不改变判定", async (t) => {
  await withTempDir("zz-inspect-", async (root) => {
    await makeBook(root, "book");
    const work = path.join(root, "book");
    for (const id of ["C001", "C002", "C003"])
      await makeChapter(work, id, id === "C002" ? "承接上章，船来接我。" : "细雨。");
    await books.listChapters(work);
    const reads = [];
    let scans = 0;
    const read = fs.readFile,
      scan = fs.readdir;
    t.mock.method(fs, "readFile", async (file, ...opts) => {
      if (path.dirname(file) === path.join(work, "chapters")) reads.push(path.basename(file));
      return read(file, ...opts);
    });
    t.mock.method(fs, "readdir", async (dir, ...opts) => {
      if (dir === path.join(work, "chapters")) scans++;
      return scan(dir, ...opts);
    });
    const report = await inspectWorkCommand(work, { chapterIds: ["C002"], codes: ["unrelated"] });
    assert.equal(report.chapterCount, 1);
    assert.equal(report.hygieneFlagged, 1);
    assert.ok(report.codeCounts.fourth_wall >= 1);
    assert.equal(report.chapters[0].report.hygienePassed, false);
    assert.deepEqual(report.chapters[0].report.track1, []);
    assert.deepEqual([...report.failedIds, ...report.changedIds], []);
    assert.deepEqual(reads, ["C002.md", "C002.md"]);
    assert.equal(scans, 1);
  });
});

test("V6.1 按原顺序报告等长外改、删除及身份变化；取消或读错误不得放行", async (t) => {
  await withTempDir("zz-version-", async (root) => {
    await makeBook(root, "book");
    const work = path.join(root, "book");
    for (const id of ["C001", "C002", "C003"]) await makeChapter(work, id, "甲上船。");
    const rows = (await books.listChapters(work)).reverse();
    const first = chapter(work, "C001");
    const raw = await fs.readFile(first, "utf8");
    await fs.writeFile(first, raw.replace("甲上船", "乙上船"));
    await fs.unlink(chapter(work, "C003"));
    assert.deepEqual(await changedDuringInspection(work, rows), ["C003", "C001"]);
    const middle = chapter(work, "C002");
    const midRaw = await fs.readFile(middle, "utf8");
    await fs.writeFile(middle, midRaw.replace("C002", "C004"));
    assert.deepEqual(await changedDuringInspection(work, rows), ["C003", "C002", "C001"]);
    const abort = new AbortController();
    const read = fs.readFile;
    t.mock.method(fs, "readFile", async (file, ...opts) => {
      if (file === middle) abort.abort();
      return read(file, ...opts);
    });
    await assert.rejects(changedDuringInspection(work, [rows[1]], abort.signal), {
      name: "AbortError",
    });
    faultOnce(t, "readFile", (p) => p === middle);
    await assert.rejects(changedDuringInspection(work, [rows[1]]), { code: "storage.io" });
  });
});

test("V6.1 从 v2 重建派生索引，冷建无按 id 删除，热更和移除均保持 FTS 整数键一致", async (t) => {
  await withTempDir("zz-index-", async (root) => {
    await makeBook(root, "book");
    const work = path.join(root, "book");
    const first = await makeChapter(work, "C001", "桐花落在屋檐。");
    await makeChapter(work, "C002", "远山升起雾气。");
    const dbFile = indexPath(work);
    closeIndexDb(dbFile);
    const old = new DatabaseSync(dbFile);
    try {
      old.exec(
        "UPDATE meta_info SET value='2' WHERE key='schema_version'; DROP TABLE chapter_meta; CREATE TABLE chapter_meta (id TEXT PRIMARY KEY);",
      );
    } finally {
      old.close();
    }
    const original = DatabaseSync.prototype.prepare;
    const statements = [];
    t.mock.method(DatabaseSync.prototype, "prepare", function (sql) {
      statements.push(sql);
      return original.call(this, sql);
    });
    const list = () => books.listChapters(work);
    const match = (term, options) =>
      searchChapterIndex(work, [term], 10, parseChapterForIndex, options);
    const cold = await Promise.all([list(), list()]);
    assert.deepEqual(cold[0], cold[1]);
    assert.equal(cold[0].length, 2);
    assert.ok(!statements.some((sql) => /DELETE FROM chapters_fts/i.test(sql)));
    assert.deepEqual(await match("桐花"), ["C001"]);
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      assert.equal(
        db.prepare("SELECT value FROM meta_info WHERE key='schema_version'").get().value,
        "3",
      );
      const rows = () =>
        db
          .prepare(
            "SELECT m.id,m.chapter_key FROM chapter_meta m JOIN chapters_fts f ON m.chapter_key=f.rowid AND m.id=f.id ORDER BY m.id",
          )
          .all();
      const before = rows();
      assert.equal(before.length, 2);
      await books.saveChapter(work, {
        chapterId: "C001",
        body: "飞雪落在屋檐。",
        expectedRevision: first.meta.revision,
      });
      assert.deepEqual(await match("桐花"), []);
      assert.deepEqual(await match("飞雪"), ["C001"]);
      assert.deepEqual(await match("远山", { beforePosition: 2 }), []);
      assert.deepEqual(rows(), before);
      const file = chapter(work, "C002");
      await fs.appendFile(file, "飞雪。");
      assert.deepEqual((await match("飞雪")).sort(), ["C001", "C002"]);
      assert.deepEqual(rows(), before);
      await fs.unlink(file);
      await removeChapterIndexEntries(work, ["C002", "missing"]);
      assert.deepEqual(await match("远山"), []);
      assert.deepEqual(rows(), before.slice(0, 1));
      await fs.unlink(chapter(work, "C001"));
      assert.deepEqual(await list(), []);
      assert.equal(db.prepare("SELECT count(*) AS n FROM chapters_fts").get().n, 0);
      assert.ok(!statements.some((sql) => /DELETE FROM chapters_fts WHERE id\s*=/i.test(sql)));
    } finally {
      db.close();
    }
  });
});

test("V6.1 会话切换和载荷在同一事务提交；写指针失败保留原会话", async () => {
  await withTempDir("zz-pointer-", async (root) => {
    const file = path.join(root, "state.sqlite");
    const record = {
      targetKey: "work",
      id: "first",
      title: "首条",
      updated: "2026-01-01",
      userMessages: 1,
      payload: "原文",
    };
    saveConversationRecord(file, record, true);
    const next = { ...record, id: "second", payload: "续文" };
    saveConversationRecord(file, next);
    assert.equal(getCurrentConversationId(file, "work"), "first");
    const db = new DatabaseSync(file);
    try {
      db.exec(
        "CREATE TRIGGER fail_pointer BEFORE UPDATE ON conversation_pointers BEGIN SELECT RAISE(ABORT, 'pointer unavailable'); END;",
      );
      assert.throws(
        () => saveConversationRecord(file, { ...next, payload: "修订" }, true),
        /pointer unavailable/,
      );
      assert.equal(readConversationPayload(file, "work", "second"), "续文");
      assert.equal(getCurrentConversationId(file, "work"), "first");
      db.exec("DROP TRIGGER fail_pointer");
      saveConversationRecord(file, { ...next, payload: "修订" }, true);
      assert.equal(readConversationPayload(file, "work", "second"), "修订");
      assert.equal(getCurrentConversationId(file, "work"), "second");
    } finally {
      db.close();
    }
  });
});

test("V6.1 存储巡检：日志目录或合章历史目录暂时不可读不能返回假空", async (t) => {
  await withTempDir("zz-health-", async (root) => {
    const roots = {
      fanqie: path.join(root, "books"),
      toutiao: path.join(root, "articles"),
      library: path.join(root, "library"),
    };
    await fs.mkdir(roots.fanqie);
    await makeBook(roots.fanqie, "book");
    const journal = path.join(roots.fanqie, "book", ".journal");
    await fs.mkdir(journal);
    await fs.writeFile(path.join(journal, "pending.json"), "{}");
    const health = createStorageHealth({
      workspace: () => ({ root, roots, readonly: false }),
      locks: { inspectStale: async () => [] },
    });
    for (const folder of [roots.fanqie, journal, path.join(roots.fanqie, "book", "history")]) {
      faultOnce(t, "readdir", (dir) => dir === folder);
      await assert.rejects(health.inspect(), { code: "storage.io" });
      assert.deepEqual((await health.inspect()).pendingIntents, [{ dir: journal, id: "pending" }]);
    }
  });
});
