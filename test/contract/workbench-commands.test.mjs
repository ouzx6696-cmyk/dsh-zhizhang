import {
  title as sampleTitle,
  body as sampleBody,
  card as sampleCard,
} from "../support/article-sample.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { APP_VERSION } from "@zhizhang/core/version";
import { commands as fanqieCommands, fanqieTools } from "@zhizhang/fanqie";
import { asOfBible } from "@zhizhang/fanqie/view";
import { DESKTOP_COPY as uiCopy } from "@zhizhang/ui/copy";
import { COMMAND_POLICY, parseCommandInput } from "../../apps/desktop/src/shared/contract/index.js";
import {
  dispatchWorkbenchCommand,
  isWorkbenchCommand,
} from "../../apps/desktop/src/main/commands.js";
import { safeId, workDirName } from "../../apps/desktop/src/main/commands-shared.js";
import { IPC_PARSERS } from "../../apps/desktop/src/main/ipc/parsers.js";
import { withTempDir } from "../support/fixtures.mjs";
import { createTestCommandContext } from "../support/harness.mjs";

test("workbench/contract COMMAND_POLICY 与 parseCommandInput 保持单源同步", () => {
  const names = Object.keys(COMMAND_POLICY);
  assert.ok(names.length > 0);
  for (const name of names) {
    assert.equal(isWorkbenchCommand(name), true);
    assert.ok(COMMAND_POLICY[name].access === "read" || COMMAND_POLICY[name].access === "write");
    if (COMMAND_POLICY[name].refresh !== undefined) {
      assert.equal(typeof COMMAND_POLICY[name].refresh, "string");
    }
  }
  assert.equal(isWorkbenchCommand("unknown.command"), false);

  const parsed = parseCommandInput("fanqie.work.create", {
    root: "/tmp/books",
    title: "测试书",
    premise: "开局",
    grade: "standard",
  });
  assert.equal(parsed.title, "测试书");
  const inspectParsed = parseCommandInput("fanqie.work.inspect", {
    work: "/tmp/book",
    includeSeams: true,
    includeVoiceBaseline: true,
    includeOverdueForeshadowing: true,
    codes: ["first_order_cliche", "para_thick"],
    limit: 10,
  });
  assert.equal(inspectParsed.includeSeams, true);
  assert.deepEqual(inspectParsed.codes, ["first_order_cliche", "para_thick"]);
  const legacyParsed = parseCommandInput("fanqie.work.previewLegacy", {
    root: "/tmp/books",
    sourcePath: "/tmp/books/raw.txt",
    sourceKind: "single_txt",
    onDuplicate: "suffix",
    prefaceMode: "merge-into-first",
    stripNotes: true,
  });
  assert.equal(legacyParsed.onDuplicate, "suffix");
  assert.equal(legacyParsed.prefaceMode, "merge-into-first");
  assert.equal(legacyParsed.stripNotes, true);
  assert.throws(
    () =>
      parseCommandInput("fanqie.work.previewLegacy", {
        root: "/tmp/books",
        sourcePath: "/tmp/books/raw.txt",
        sourceKind: "single_txt",
        onDuplicate: "error",
      }),
    (err) => isAppError(err, "input.invalid"),
  );
  const ctxParsed = parseCommandInput("fanqie.context.preview", {
    work: "/tmp/book",
    chapterId: "ch-001",
    budgetTokens: 4000,
    maxActHan: 12000,
    noProse: true,
  });
  assert.equal(ctxParsed.budgetTokens, 4000);
  assert.equal(ctxParsed.maxActHan, 12000);
  assert.equal(ctxParsed.noProse, true);
  assert.throws(
    () => parseCommandInput("fanqie.work.create", { root: "", title: "" }),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => parseCommandInput("fanqie.chapter.finalize", { work: "/tmp/book", chapter: "ch-001" }),
    (err) => isAppError(err, "input.invalid"),
  );
});

test("工作台版本基线、安全 ID/目录命名与 IPC 边界解析保持一致", () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+/);
  assert.equal(FORMAT_VERSION, "zhizhang/6.0");

  // 上下文层命名统一：context_build 工具描述与 UI 文案中不再残留旧的 L0–L4 / L0-L4 措辞
  const toolsText = JSON.stringify(
    fanqieTools("lead", { mode: "fanqie", path: "/tmp/book" }).map((t) => ({
      name: t.name,
      description: t.description,
      schema: t.jsonSchema,
    })),
  );
  assert.doesNotMatch(toolsText, /L0[\u2013-]L4/);
  assert.doesNotMatch(JSON.stringify(uiCopy), /L0[\u2013-]L4/);

  assert.equal(safeId("ch-001", "chapterId"), "ch-001");
  assert.throws(
    () => safeId("../escape", "chapterId"),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => safeId("CON", "chapterId"),
    (err) => isAppError(err, "input.invalid"),
  );

  assert.equal(workDirName("《夜航船》:第一卷?"), "《夜航船》第一卷");
  assert.throws(
    () => workDirName("CON"),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => workDirName("///???"),
    (err) => isAppError(err, "input.invalid"),
  );

  const call = IPC_PARSERS["workbench.call"]([
    { command: "skills.list", input: { mode: "fanqie" } },
  ]);
  assert.equal(call[0].command, "skills.list");
  assert.throws(
    () => IPC_PARSERS["workbench.call"]([{ command: "unknown.cmd", input: {} }]),
    (err) => isAppError(err, "input.invalid"),
  );
});

test("工作台命令分派覆盖全部 COMMAND_POLICY 契约命令并验证门禁错误码", async () => {
  await withTempDir("zz-contract-cmd-", async (base) => {
    const ctx = createTestCommandContext(base, { root: path.join(base, "ws") });
    const roots = ctx.roots();
    await fs.mkdir(roots.fanqie, { recursive: true });
    await fs.mkdir(roots.toutiao, { recursive: true });
    await fs.mkdir(roots.library, { recursive: true });

    const covered = new Set();
    const mark = (command) => {
      covered.add(command);
      return command;
    };
    const run = (command, input) => dispatchWorkbenchCommand({ command, input }, ctx);
    const expectCode = (promise, code) => assert.rejects(promise, (err) => isAppError(err, code));

    await expectCode(run(mark("fanqie.trial"), { idea: "初雪", pace: "slow" }), "model.auth");
    // 1. 番茄长篇命令
    const created = await run(mark("fanqie.work.create"), {
      root: roots.fanqie,
      title: "夜航",
      writing: { story: "权谋群像", voice: "冷峻克制" },
      premise: "雨夜",
      grade: "economy",
    });
    const work = created.workPath;
    assert.equal(path.basename(work), "夜航");
    await expectCode(
      run("fanqie.work.create", {
        root: roots.fanqie,
        title: "夜航",
        premise: "",
        grade: "economy",
      }),
      "input.invalid",
    );
    await expectCode(
      run("fanqie.work.create", {
        root: path.join(base, "elsewhere"),
        title: "外面",
        premise: "",
        grade: "economy",
      }),
      "input.invalid",
    );
    assert.equal(
      (await run(mark("fanqie.work.settings"), { work, targetWords: 1000 })).settings.targetWords,
      1000,
    );

    const saved = await run(mark("fanqie.chapter.save"), {
      work,
      chapter: "ch-001",
      base: "",
      body: "林川推开门。\n\n他说道：走吧。",
      title: "雨夜",
    });
    assert.equal(saved.row.status, "drafted");
    await expectCode(
      run("fanqie.chapter.save", { work, chapter: "ch-001", base: "rev-stale", body: "x" }),
      "storage.conflict",
    );
    const resaved = await run("fanqie.chapter.save", {
      work,
      chapter: "ch-001",
      base: saved.revision,
      body: "林川推开门。\n\n他攥紧拳头。",
    });
    assert.notEqual(resaved.revision, saved.revision);

    const snap = await run(mark("fanqie.snapshot"), { work });
    assert.equal(snap.full, true);
    assert.equal(snap.rows.length, 1);
    const chapter = await run(mark("fanqie.chapter.get"), { work, chapter: "ch-001" });
    assert.match(chapter.body, /攥紧拳头/);
    const same = await run("fanqie.snapshot", { work, since: snap.revision });
    assert.equal(same.full, false);
    assert.equal(snap.writing.voice, "冷峻克制");
    await run("fanqie.work.settings", { work, writing: { pace: "layered" } });
    const changed = await run("fanqie.snapshot", { work, since: snap.revision });
    assert.equal(changed.full, true);
    assert.deepEqual(changed.writing, { story: "权谋群像", voice: "冷峻克制", pace: "layered" });
    await run("fanqie.work.settings", {
      work,
      writing: {
        chapterLength: { min: 1800, max: 2200 },
        flavor: { gaze: "贴着主角", hardBans: ["扫码"] },
      },
    });
    await run("fanqie.work.settings", {
      work,
      writing: { flavor: { gaze: "改跟债主" }, chapterLength: null },
    });
    const flavored = await run(mark("fanqie.snapshot"), { work });
    assert.deepEqual(flavored.writing.flavor, { gaze: "改跟债主", hardBans: ["扫码"] });
    assert.ok(!("chapterLength" in flavored.writing));
    const histList = await run(mark("fanqie.chapter.history"), { work, chapter: "ch-001" });
    assert.equal(histList.snapshots.length, 1);
    const histSnap = await run("fanqie.chapter.history", {
      work,
      chapter: "ch-001",
      snapshot: histList.snapshots[0].fileName,
    });
    assert.match(histSnap.body ?? "", /说道：走吧/);

    await run("fanqie.work.settings", { work, requireEditorPass: true });
    await expectCode(run("fanqie.chapter.finalize", { work, chapter: "ch-001" }), "input.invalid");
    await expectCode(
      run(mark("fanqie.chapter.finalize"), { work, chapter: "ch-001", base: chapter.revision }),
      "gate.denied",
    );
    const reviewed = await run(mark("fanqie.chapter.review"), {
      work,
      chapter: "ch-001",
      verdict: "pass",
      base: chapter.revision,
    });
    assert.equal(reviewed.status, "reviewed");
    const finalized = await run("fanqie.chapter.finalize", {
      work,
      chapter: "ch-001",
      base: reviewed.revision,
    });
    assert.equal(finalized.status, "final");
    assert.notEqual(reviewed.revision, chapter.revision);
    assert.notEqual(finalized.revision, reviewed.revision);
    for (const base of ["", chapter.revision, reviewed.revision]) {
      await expectCode(
        run("fanqie.chapter.save", { work, chapter: "ch-001", base, body: "旧窗口" }),
        "storage.conflict",
      );
    }

    const candDir = path.join(work, "candidates", "ch-001");
    await fs.mkdir(candDir, { recursive: true });
    await fs.writeFile(path.join(candDir, "c1.md"), "# 第一章 夜雨\n\n候选正文一。");
    await fs.writeFile(path.join(candDir, "c2.md"), "# 第一章 夜雨\n\n候选正文二。");
    assert.equal(
      (await run(mark("fanqie.candidate.list"), { work, chapter: "ch-001" })).candidates.length,
      2,
    );
    const c1 = await run(mark("fanqie.candidate.get"), {
      work,
      chapter: "ch-001",
      candidateId: "c1",
    });
    const c2 = await run("fanqie.candidate.get", { work, chapter: "ch-001", candidateId: "c2" });
    assert.match(c1.body, /候选正文一/);
    assert.ok(c1.revision && c2.revision && c1.revision !== c2.revision);
    await expectCode(
      run("fanqie.candidate.accept", {
        work,
        chapter: "ch-001",
        candidateId: "c1",
        base: finalized.revision,
      }),
      "input.invalid",
    );
    await expectCode(
      run(mark("fanqie.candidate.accept"), {
        work,
        chapter: "ch-001",
        candidateId: "c1",
        candidateRevision: c1.revision,
        base: "rev-stale",
      }),
      "storage.conflict",
    );
    const finalInput = { work, chapter: "ch-001", base: finalized.revision };
    await expectCode(
      run("fanqie.chapter.save", { ...finalInput, body: "不得改定稿" }),
      "gate.denied",
    );
    await expectCode(
      run("fanqie.candidate.accept", {
        ...finalInput,
        candidateId: "c1",
        candidateRevision: c1.revision,
      }),
      "gate.denied",
    );
    await expectCode(
      run("fanqie.chapter.review", { ...finalInput, verdict: "pass" }),
      "gate.denied",
    );
    const reopened = await run(mark("fanqie.chapter.reopen"), finalInput);
    assert.equal(reopened.status, "drafted");
    await expectCode(run("fanqie.chapter.reopen", finalInput), "storage.conflict");
    const accepted = await run("fanqie.candidate.accept", {
      work,
      chapter: "ch-001",
      candidateId: "c1",
      candidateRevision: c1.revision,
      base: reopened.revision,
    });
    assert.ok(accepted.revision);
    assert.ok(
      (
        await run(mark("fanqie.candidate.reject"), {
          work,
          chapter: "ch-001",
          candidateId: "c2",
          candidateRevision: c2.revision,
        })
      ).rejectedAt,
    );

    const bible = await run(mark("fanqie.bible.get"), { work });
    assert.deepEqual(bible.entities, []);
    const view = await run(mark("fanqie.bible.view"), { work, position: 1 });
    assert.equal(view.position, 1);
    const at = "2026-11-15T00:00:00.000Z";
    const proposed = await run(mark("fanqie.bible.propose"), {
      work,
      ops: [
        {
          type: "entity.upsert",
          entity: {
            id: "e-linchuan",
            kind: "character",
            name: "林川",
            aliases: ["川哥"],
            summary: "主角",
            locked: [],
            provenance: { source: "author", at },
          },
        },
      ],
      from: { source: "author", at },
    });
    assert.equal(proposed.items.length, 1);
    await expectCode(
      run("fanqie.bible.propose", {
        work,
        ops: [{ type: "entity.upsert" }],
        from: { source: "author", at },
      }),
      "input.invalid",
    );
    assert.deepEqual(
      await run(mark("fanqie.bible.decide"), {
        work,
        id: proposed.items[0].id,
        decision: "accept",
      }),
      { ok: true },
    );
    const viewAfter = await run("fanqie.bible.view", { work, position: 1 });
    assert.deepEqual(asOfBible(await run("fanqie.bible.get", { work }), 1), viewAfter);
    const batchProposed = await run("fanqie.bible.propose", {
      work,
      ops: [
        {
          type: "state.add",
          entry: {
            id: "s-injury",
            entity: "e-linchuan",
            field: "伤势",
            value: "轻微擦伤",
            mode: "replace",
            since: 1,
            status: "confirmed",
            provenance: { source: "author", at },
          },
        },
      ],
      from: { source: "author", at },
    });
    assert.deepEqual(
      await run(mark("fanqie.bible.decideMany"), {
        work,
        ids: batchProposed.items.map((item) => item.id),
        decision: "accept",
      }),
      { applied: 1, accepted: batchProposed.items.map((item) => item.id), skipped: [] },
    );
    assert.ok(Array.isArray((await run(mark("fanqie.bible.audit"), { work, upTo: 1 })).findings));
    const traced = await run(mark("fanqie.bible.trace"), {
      work,
      query: "川哥",
      includeBody: true,
    });
    assert.equal(traced.matchedEntity?.id, "e-linchuan");
    assert.ok(traced.events.length >= 1);

    const lockedRes = await run(mark("fanqie.bible.updateEntityLocks"), {
      work,
      entityId: "e-linchuan",
      locked: ["左腕戴旧怀表"],
    });
    assert.deepEqual(lockedRes.locked, ["左腕戴旧怀表"]);

    const rollupRes = await run(mark("fanqie.bible.upsertRollup"), {
      work,
      rollup: {
        id: "rollup-act-v1-1-5",
        scope: "act",
        volume: 1,
        title: "第一幕",
        startChapter: 1,
        endChapter: 5,
        summary: "初入迷雾航线。",
        keyTurns: ["夜航启程"],
        openThreads: ["怀表来历"],
      },
    });
    assert.equal(rollupRes.id, "rollup-act-v1-1-5");

    const emptyPlan = await run(mark("fanqie.plan.get"), { work });
    assert.deepEqual(emptyPlan.volumes, []);
    const savedPlan = await run(mark("fanqie.plan.save"), {
      work,
      volumes: [
        {
          volume: 1,
          title: "第一卷 迷雾航线",
          summary: "出航遇险",
          startChapter: 1,
          endChapter: 10,
          acts: [{ id: "v1-a1", title: "第一幕", startChapter: 1, endChapter: 5, goal: "启航" }],
        },
      ],
      outlines: [
        {
          position: 2,
          volume: 1,
          actId: "v1-a1",
          title: "雾中灯塔",
          synopsis: "林川发现废弃灯塔信号",
          conflict: "暗礁阻路",
          hook: "灯光拼出摩尔斯电码",
        },
      ],
    });
    assert.equal(savedPlan.volumes.length, 1);

    const createdCh = await run(mark("fanqie.chapter.createFromOutline"), {
      work,
      position: 2,
    });
    assert.equal(createdCh.id, "ch-002");
    const ctxPreview = await run(mark("fanqie.context.preview"), {
      work,
      chapterId: "ch-002",
    });
    assert.equal(ctxPreview.outlineSource, "book-outline");

    const legacyTxt = path.join(roots.fanqie, "old-sample.txt");
    await fs.writeFile(legacyTxt, "第一章 旧书开局\n\n这是导入的第一章正文内容。", "utf8");
    const previewed = await run(mark("fanqie.work.previewLegacy"), {
      root: roots.fanqie,
      sourcePath: legacyTxt,
      sourceKind: "single_txt",
    });
    assert.equal(previewed.chapterCount, 1);
    const importedLegacy = await run(mark("fanqie.work.importLegacy"), {
      root: roots.fanqie,
      title: "旧书导入样本",
      sourcePath: legacyTxt,
      sourceKind: "single_txt",
      grade: "standard",
      chapterStatus: "drafted",
    });
    assert.equal(importedLegacy.chapterCount, 1);

    await expectCode(
      run(mark("fanqie.reference.bind"), { work, sourceId: "s1" }),
      "input.not_found",
    );

    // 2. 头条命令
    await expectCode(
      run(mark("toutiao.article.create"), {
        root: roots.toutiao,
        genre: "不存在的体裁",
        driver: "账本型",
      }),
      "input.invalid",
    );
    const { articleDir } = await run("toutiao.article.create", {
      root: roots.toutiao,
      genre: "微头条",
      driver: "账本型",
    });
    assert.equal((await run(mark("toutiao.articles"), { root: roots.toutiao })).rows.length, 1);
    assert.deepEqual(
      await run(mark("toutiao.source.register"), {
        articleDir,
        sourceId: "s1",
        kind: "paste",
        content: "养老金上调 2%。",
      }),
      { sourceId: "s1" },
    );
    assert.deepEqual(await run(mark("toutiao.draft.get"), { articleDir }), {
      file: "",
      title: "",
      body: "",
      revision: "",
    });
    await fs.writeFile(path.join(articleDir, "card.json"), JSON.stringify(sampleCard));
    assert.deepEqual(await run(mark("toutiao.draft.choices"), { articleDir }), []);
    await expectCode(
      run(mark("toutiao.draft.select"), { articleDir, file: "rev-001.md", digest: "0".repeat(64) }),
      "storage.conflict",
    );
    const draft1 = await run(mark("toutiao.draft.save"), {
      articleDir,
      title: sampleTitle,
      body: "第一版正文。",
    });
    const draft2 = await run("toutiao.draft.save", {
      articleDir,
      title: sampleTitle,
      body: sampleBody,
      revision: draft1.revision,
    });
    await expectCode(
      run("toutiao.draft.save", { articleDir, body: "过期", revision: draft1.revision }),
      "storage.conflict",
    );

    await expectCode(
      run(mark("toutiao.article.transition"), { articleDir, to: "已交稿" }),
      "gate.denied",
    );
    await run("toutiao.article.transition", { articleDir, to: "待验收" });
    await expectCode(
      run("toutiao.article.transition", {
        articleDir,
        to: "已验收",
        expectedRevision: draft1.revision,
      }),
      "storage.conflict",
    );
    await run("toutiao.article.transition", {
      articleDir,
      to: "已验收",
      expectedRevision: draft2.revision,
    });
    const draft3 = await run("toutiao.draft.save", {
      articleDir,
      title: sampleTitle,
      body: sampleBody.replace("王姐", "李姐"),
      revision: draft2.revision,
    });
    assert.equal(
      JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8")).status,
      "初稿待改",
    );
    await expectCode(
      run("toutiao.article.deliver", {
        articleDir,
        title: sampleTitle,
        body: sampleBody.replace("王姐", "李姐"),
      }),
      "gate.denied",
    );
    await run("toutiao.article.transition", { articleDir, to: "待验收" });
    await run("toutiao.article.transition", {
      articleDir,
      to: "已验收",
      expectedRevision: draft3.revision,
    });
    await expectCode(
      run("toutiao.article.deliver", {
        articleDir,
        title: "替换标题",
        body: sampleBody.replace("王姐", "李姐"),
        expectedRevision: draft3.revision,
      }),
      "storage.conflict",
    );
    const delivered = await run(mark("toutiao.article.deliver"), {
      expectedRevision: draft3.revision,
      articleDir,
      title: sampleTitle,
      body: sampleBody.replace("王姐", "李姐"),
    });
    assert.match(
      await fs.readFile(delivered.deliveryPath, "utf8"),
      /——AI 到此止步。是否采用、何时发布由你决定。\n$/,
    );
    await expectCode(
      run("toutiao.draft.save", {
        articleDir,
        body: "交稿后篡改。",
        revision: draft3.revision,
      }),
      "gate.denied",
    );

    const ledgerPath = path.join(roots.toutiao, "ledger.csv");
    assert.equal((await run(mark("toutiao.ledger.show"), { ledgerPath })).total, 1);
    const cardPath = path.join(articleDir, "card.json");
    await fs.writeFile(
      cardPath,
      JSON.stringify({
        体裁: "短图文",
        主驱动: "账本型",
        内容线: "资讯线",
        垂类: "民生社保",
        主标题: "退休金到手多少",
        主问题: "到手多少",
        核心事实: ["上调2%"],
        读者: "职工",
      }),
    );
    const articleId = path.basename(articleDir);
    await run(mark("toutiao.ledger.add"), { cardPath, ledgerPath, articleId });
    const moved = await run(mark("toutiao.ledger.status"), {
      title: "退休金到手多少",
      to: "已交稿",
      ledgerPath,
      articleId,
    });
    assert.equal(moved.row.状态, "已交稿");
    const importedMetrics = await run(mark("toutiao.metrics.import"), {
      articleId,
      metricsJson: JSON.stringify([{ 日期: "2026-11-15", 阅读: "100" }]),
      ledgerPath,
    });
    assert.equal(importedMetrics.row.阅读, "100");
    assert.equal(draft2.revision.length > 0, true);

    // 3. 技能命令
    const listedSkills = await run(mark("skills.list"), { mode: "fanqie" });
    assert.ok(listedSkills.skills.length >= 1);
    const skillDetail = await run(mark("skills.get"), {
      mode: "fanqie",
      skillId: "write-chapter",
    });
    assert.equal(skillDetail.skill.id, "write-chapter");
    const forkedSkill = await run(mark("skills.fork"), {
      mode: "fanqie",
      sourceId: "write-chapter",
      targetId: "my-write-skill",
    });
    assert.equal(forkedSkill.skill.source, "user");
    const savedSkill = await run(mark("skills.save"), {
      mode: "fanqie",
      skillId: "my-write-skill",
      content: [
        "---",
        "id: my-write-skill",
        "name: 我的写章技能",
        "command: /my-write",
        "mode: fanqie",
        "description: 定制写章流程",
        "---",
        "",
        "# 我的写章规则",
        "三句内起冲突。",
      ].join("\n"),
    });
    assert.equal(savedSkill.skill.name, "我的写章技能");
    assert.deepEqual(
      await run(mark("skills.delete"), { mode: "fanqie", skillId: "my-write-skill" }),
      { deleted: true },
    );

    // 4. 拆书库与计划晋升/合章命令
    const meta = await run(mark("library.import"), {
      libraryRoot: roots.library,
      id: "s1",
      title: "样书",
      content: "第一章 开端",
    });
    assert.equal(meta.id, "s1");
    const libList = await run(mark("library.list"), { libraryRoot: roots.library });
    assert.ok(libList.sources.some((s) => s.id === "s1"));
    const emptyLibCards = await run(mark("library.cards"), {
      libraryRoot: roots.library,
      sourceId: "s1",
    });
    assert.deepEqual(emptyLibCards.cards, []);
    const savedCards = await run(mark("library.cards.save"), {
      libraryRoot: roots.library,
      sourceId: "s1",
      cards: [
        {
          id: "card-1",
          title: "开篇亮钩",
          category: "开篇",
          layer: "scene",
          dimension: "hook",
          pattern: "首段抛出反常事件并留下明确悬念",
          example: "第一章 开端",
          usage: "前300字内落地",
        },
      ],
    });
    assert.equal(savedCards.cards[0].quoteStatus, "verified");

    const createdWork = await run("fanqie.work.create", {
      root: roots.fanqie,
      title: "技法绑定验证书",
      premise: "测试",
      grade: "economy",
      scale: "short",
    });
    await run("fanqie.chapter.save", {
      work: createdWork.workPath,
      chapter: "ch-001",
      base: "",
      body: "一",
    });
    await run("fanqie.chapter.save", {
      work: createdWork.workPath,
      chapter: "ch-002",
      base: "",
      body: "二",
    });
    const mergeRes = await run(mark("fanqie.chapter.merge"), {
      work: createdWork.workPath,
      chapterIds: ["ch-001", "ch-002"],
      title: "首二合并",
    });
    assert.equal(mergeRes.keptChapterId, "ch-001");
    await run("fanqie.reference.bind", {
      work: createdWork.workPath,
      sourceId: "s1",
      cardIds: ["card-1"],
    });
    assert.equal(
      (await run(mark("fanqie.reference.list"), { work: createdWork.workPath })).bindings.length,
      1,
    );

    const stagedPlan = await fanqieCommands.stagePlanProposal(
      createdWork.workPath,
      {
        proposalId: "prop-cmd-1",
        summary: "命令分派晋升验证",
        outlines: [
          { position: 1, title: "晋升章纲", synopsis: "测试梗概", conflict: "冲突", hook: "钩子" },
        ],
      },
      ctx.locks,
      ctx.clock,
    );
    await run(mark("fanqie.plan.promote"), {
      work: createdWork.workPath,
      proposalId: stagedPlan.proposalId,
      revision: stagedPlan.revision,
      baseRevision: stagedPlan.baseRevision,
    });
    assert.equal((await run("fanqie.plan.get", { work: createdWork.workPath })).outlines.length, 1);

    const inspected = await run(mark("fanqie.work.inspect"), {
      work: createdWork.workPath,
      includeSeams: true,
      includeVoiceBaseline: true,
      includeOverdueForeshadowing: true,
    });
    assert.equal(inspected.chapterCount, 1);
    assert.equal(Array.isArray(inspected.chapters), true);
    assert.equal(inspected.voiceBaseline, null);

    // 新增的连载、交换与保护命令也走统一分派
    assert.equal(typeof (await run(mark("fanqie.work.metadata"), { work })).id, "string");
    await expectCode(
      run(mark("fanqie.work.protection"), {
        work,
        publishedThrough: "ch-001",
        scheduledLocks: [],
        confirmed: false,
        expectedProtection: { publishedThrough: "", scheduledLocks: [] },
      }),
      "gate.denied",
    );
    const protection = await run("fanqie.work.protection", {
      work,
      publishedThrough: "ch-001",
      scheduledLocks: ["ch-001"],
      confirmed: true,
      expectedProtection: { publishedThrough: "", scheduledLocks: [] },
    });
    assert.equal(protection.scheduledLocks?.[0], "ch-001");
    await expectCode(
      run(mark("fanqie.chapter.previewMerge"), {
        work: createdWork.workPath,
        chapterIds: ["ch-001", "ch-002"],
      }),
      "input.not_found",
    );
    const serialPreview = await run(mark("fanqie.serial.preview"), {
      work: createdWork.workPath,
      runId: "cmd",
      startChapter: 1,
      endChapter: 1,
      versions: 1,
    });
    const serialRun = await run(mark("fanqie.serial.run"), {
      work: createdWork.workPath,
      runId: "cmd",
      startChapter: 1,
      endChapter: 1,
      versions: 1,
      expectedRevision: serialPreview.revision,
    });
    assert.equal(serialRun.status, "blocked");
    assert.ok(Array.isArray(await run(mark("fanqie.serial.list"), { work: createdWork.workPath })));
    assert.ok(
      Array.isArray(
        await run(mark("fanqie.serial.impact"), { work: createdWork.workPath, runId: "cmd" }),
      ),
    );
    assert.deepEqual(
      await run(mark("fanqie.serial.cancel"), { work: createdWork.workPath, runId: "cmd" }),
      { cancelled: false },
    );
    assert.ok(
      Array.isArray(await run(mark("fanqie.serial.archives"), { work: createdWork.workPath })),
    );
    await expectCode(
      run(mark("fanqie.serial.settlementPreview"), {
        work: createdWork.workPath,
        scope: "act",
        endChapter: 1,
      }),
      "input.invalid",
    );
    await expectCode(
      run(mark("fanqie.serial.archivePreview"), {
        work: createdWork.workPath,
        scope: "act",
        endChapter: 1,
      }),
      "input.invalid",
    );
    await expectCode(
      run(mark("fanqie.serial.settlementConfirm"), {
        work: createdWork.workPath,
        scope: "act",
        endChapter: 1,
        expectedRevision: "x",
      }),
      "input.invalid",
    );
    await expectCode(
      run(mark("fanqie.serial.history"), { work: createdWork.workPath, revision: "x" }),
      "storage.conflict",
    );
    await expectCode(
      run(mark("fanqie.exchange.previewImport"), { root: roots.fanqie, files: [] }),
      "input.invalid",
    );
    await expectCode(
      run(mark("fanqie.exchange.import"), {
        root: roots.fanqie,
        ticket: "missing",
        fingerprint: "missing",
        name: "导入",
      }),
      "storage.conflict",
    );
    const exportPreview = await run(mark("fanqie.exchange.previewExport"), {
      work: createdWork.workPath,
    });
    assert.equal(typeof exportPreview.fingerprint, "string");
    await expectCode(
      run(mark("fanqie.exchange.export"), {
        work: createdWork.workPath,
        fingerprint: exportPreview.fingerprint,
      }),
      "input.invalid",
    );

    // 断言覆盖 COMMAND_POLICY 全部契约命令且拒绝未知命令
    const all = Object.keys(COMMAND_POLICY);
    assert.ok(all.length > 0);
    assert.deepEqual(
      all.filter((c) => !covered.has(c)),
      [],
      "仍有未被集成命令测试覆盖到的契约命令",
    );
    await expectCode(run("unknown.command", {}), "input.invalid");
  });
});
