import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { createFakeModelPort } from "../support/fake-port.mjs";
import { withTempDir } from "../support/fixtures.mjs";

const ROOT = process.cwd();
const desk = await importBundle("test/support/desktop-entry.ts");

const plain = (value) => JSON.parse(JSON.stringify(value));

const plainCipher = {
  available: () => true,
  encrypt: (value) => value,
  decrypt: (value) => value,
};

async function setupCommands(base) {
  const root = path.join(base, "ws");
  const roots = {
    fanqie: path.join(root, "长篇"),
    toutiao: path.join(root, "头条"),
    library: path.join(root, "拆书库"),
  };
  for (const dir of Object.values(roots)) await fs.mkdir(dir, { recursive: true });
  const clock = createFakeClock();
  const dissectCalls = [];
  const ctx = {
    clock,
    locks: desk.createLockService(clock),
    inside(target) {
      const resolved = path.resolve(target);
      const rel = path.relative(root, resolved);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new desk.AppError("input.invalid", "outside", { path: resolved });
      }
      return resolved;
    },
    roots: () => roots,
    profiles: {
      builtin: (mode) => path.join(ROOT, "packages", mode, "profiles"),
      userDir: path.join(base, "state", "profiles"),
    },
    exportDir: path.join(base, "out"),
    workflow: {
      async startAndWait(target, kind, request) {
        dissectCalls.push({ target, kind, request });
        return {
          id: "dissect-1",
          state: "failed",
          error: { code: "model.auth", message: "未配置模型" },
        };
      },
    },
  };
  return { base, root, roots, ctx, dissectCalls };
}

const run = (ctx, command, input) => desk.dispatchWorkbenchCommand({ command, input }, ctx);

async function expectCode(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(desk.isAppError(err), true, `expected AppError, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

const covered = new Set();
function mark(command) {
  covered.add(command);
  return command;
}

const BODY = "雨落在旧码头的铁皮棚上，林川把手电压低，沿着湿滑的台阶往下走。".repeat(20);

function fanqieAnswer(req) {
  const tail = req.user.slice(-400);
  if (tail.includes("<<<END>>>")) return { text: `# 第二章 夜码头\n\n${BODY}\n<<<END>>>` };
  if (tail.includes('"scenes"')) {
    return {
      text: JSON.stringify({
        scenes: [{ title: "码头", goal: "找人", conflict: "雨夜", hook: "来电" }],
      }),
    };
  }
  if (tail.includes('"verdict"'))
    return { text: JSON.stringify({ verdict: "pass", issues: [], summary: "可以交付" }) };
  if (tail.includes('"issues"')) return { text: JSON.stringify({ issues: [] }) };
  return {
    error: Object.assign(new Error(`unexpected stage prompt: ${req.user.slice(-80)}`), {
      status: 400,
    }),
  };
}

function pipelineServices(base, port, clock, extra = {}) {
  const gateway = desk.createModelGateway(
    port,
    {
      globalConcurrency: 4,
      perRunConcurrency: 3,
      roles: { writer: { connection: "fake", model: "fake-model" } },
    },
    clock,
  );
  const events = [];
  const runs = desk.createRunStore(path.join(base, "state", "runs"));
  const workflow = desk.createWorkflowService({
    clock,
    runs,
    gateway: () => gateway,
    profileRoots: (mode) => ({
      builtinDir: path.join(ROOT, "packages", mode, "profiles"),
      userDir: path.join(base, "state", "profiles"),
    }),
    profileId: async () => "default",
    emit: (event) => events.push(event),
    ...extra,
  });
  return { workflow, events, runs };
}

function commandCtx(base, clock) {
  return {
    clock,
    locks: desk.createLockService(clock),
    inside: (p) => path.resolve(p),
    roots: () => ({
      fanqie: path.join(base, "长篇"),
      toutiao: path.join(base, "头条"),
      library: path.join(base, "拆书库"),
    }),
    profiles: {
      builtin: (m) => path.join(ROOT, "packages", m, "profiles"),
      userDir: path.join(base, "state", "profiles"),
    },
    workflow: { startAndWait: async () => assert.fail("not used") },
  };
}

test("设置解析、局部保存、历史预算键兼容、模型源变更清密与诊断去敏", async () => {
  const appearanceOnly = { ...desk.DEFAULT_SETTINGS.appearance, theme: "light" };
  const patch = desk.parseSettingsPatch({ appearance: appearanceOnly });
  assert.deepEqual(Object.keys(patch), ["appearance"]);
  assert.equal(patch.appearance.theme, "light");

  const merged = desk.mergeSettingsPatch(desk.DEFAULT_SETTINGS, {
    engine: undefined,
    appearance: { ...desk.DEFAULT_SETTINGS.appearance, fontSize: 22 },
  });
  assert.deepEqual(merged.engine, desk.DEFAULT_SETTINGS.engine);
  assert.equal(merged.appearance.fontSize, 22);

  await withTempDir("zz-settings-", async (stateRoot) => {
    const config = await desk.createConfigService({ stateRoot, cipher: plainCipher });
    const appearance = { ...desk.DEFAULT_SETTINGS.appearance, theme: "dark", fontSize: 20 };
    const saved = await config.savePatch(desk.parseSettingsPatch({ appearance }));
    assert.equal(saved.appearance.theme, "dark");
    assert.equal(saved.appearance.fontSize, 20);
    assert.deepEqual(plain(saved.engine), plain(desk.DEFAULT_SETTINGS.engine));
    const onDisk = JSON.parse(await fs.readFile(path.join(stateRoot, "settings.json"), "utf8"));
    assert.equal(onDisk.appearance.fontSize, 20);
    assert.deepEqual(onDisk.engine, plain(desk.DEFAULT_SETTINGS.engine));

    await config.savePatch(
      desk.parseSettingsPatch({
        appearance: { ...desk.DEFAULT_SETTINGS.appearance, measureChars: 38 },
      }),
    );
    const savedEngine = await config.savePatch(
      desk.parseSettingsPatch({ engine: desk.DEFAULT_SETTINGS.engine }),
    );
    assert.equal(savedEngine.appearance.measureChars, 38);

    // 模型 origin 或 provider 变更且未重填 apiKey 时必须清空已存密钥
    const baseConn = {
      id: "c1",
      label: "主连接",
      provider: "openai",
      api: "openai-completions",
      baseUrl: "https://api.example.com/v1",
      keyless: false,
      contextWindow: 32_000,
      maxTokens: 4096,
    };
    await config.saveModels({
      connections: [{ ...baseConn, apiKey: "sk-secret-keep-origin" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "sk-secret-keep-origin");

    // 同源同 provider 仅改标签与路径保留原密钥
    await config.saveModels({
      connections: [{ ...baseConn, label: "改名", baseUrl: "https://api.example.com/v2" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "sk-secret-keep-origin");

    // 改 origin 必须清空
    await config.saveModels({
      connections: [{ ...baseConn, baseUrl: "https://evil.example.net/v1" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "");

    // 改 provider 也必须清空
    await config.saveModels({
      connections: [{ ...baseConn, apiKey: "sk-secret-provider" }],
      roles: {},
    });
    await config.saveModels({
      connections: [{ ...baseConn, provider: "deepseek" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "");
  });

  // 历史 settings.json 带有已移除的 inputBudget/runBudget/moneyCap 时静默剥离
  const legacyParsed = desk.parseSettings({
    ...desk.DEFAULT_SETTINGS,
    engine: {
      ...desk.DEFAULT_SETTINGS.engine,
      inputBudget: 8000,
      runBudget: 50000,
      moneyCap: 5,
    },
  });
  assert.deepEqual(plain(legacyParsed.engine), plain(desk.DEFAULT_SETTINGS.engine));
  await withTempDir("zz-legacy-cfg-", async (stateRoot) => {
    await fs.writeFile(
      path.join(stateRoot, "settings.json"),
      JSON.stringify({
        ...desk.DEFAULT_SETTINGS,
        engine: {
          ...desk.DEFAULT_SETTINGS.engine,
          inputBudget: 8000,
          runBudget: 50000,
          moneyCap: 5,
        },
      }),
      "utf8",
    );
    const cfg = await desk.createConfigService({ stateRoot, cipher: plainCipher });
    assert.equal(cfg.issue(), undefined);
    assert.deepEqual(plain(cfg.settings().engine), plain(desk.DEFAULT_SETTINGS.engine));
  });

  // 诊断日志与导出自动去敏密钥、Bearer Token 与宿主机路径
  await withTempDir("zz-diag-", async (dir) => {
    const clock = createFakeClock();
    const diag = desk.createDiagnostics(path.join(dir, "logs"), clock);
    diag.write("model.error", {
      message:
        "Authorization Bearer abcdef123456 failed with sk-secret12345678 at C:\\Users\\bob\\book.md",
      apiKey: "should-drop",
      prompt: "should-drop-text",
    });
    const outFile = path.join(dir, "diag.json");
    await diag.export(outFile, {
      apiKey: "sk-must-not-appear",
      note: "failed at /Users/alice/secret.txt using rk-anothersecret99",
    });
    const exportedText = await fs.readFile(outFile, "utf8");
    assert.doesNotMatch(exportedText, /sk-secret12345678/);
    assert.doesNotMatch(exportedText, /sk-must-not-appear/);
    assert.doesNotMatch(exportedText, /rk-anothersecret99/);
    assert.doesNotMatch(exportedText, /abcdef123456/);
    assert.doesNotMatch(exportedText, /C:\\Users\\bob/);
    assert.doesNotMatch(exportedText, /\/Users\/alice/);
    assert.doesNotMatch(exportedText, /should-drop-text/);
  });
});

test("番茄命令：建书 → 写章 → 候选 → 导出 → 设定集，读写结果与门禁错误码都正确", async () => {
  await withTempDir("zz-cmd-fq-", async (base) => {
    const { roots, ctx } = await setupCommands(base);
    const created = await run(ctx, mark("fanqie.work.create"), {
      root: roots.fanqie,
      title: "夜航",
      premise: "雨夜",
      grade: "economy",
    });
    const work = created.workPath;
    assert.equal(path.basename(work), "夜航");
    await expectCode(
      run(ctx, "fanqie.work.create", {
        root: roots.fanqie,
        title: "夜航",
        premise: "",
        grade: "economy",
      }),
      "input.invalid",
    );
    await expectCode(
      run(ctx, "fanqie.work.create", {
        root: path.join(base, "elsewhere"),
        title: "外面",
        premise: "",
        grade: "economy",
      }),
      "input.invalid",
    );

    assert.equal(
      (await run(ctx, mark("fanqie.work.list"), { root: roots.fanqie })).works.length,
      1,
    );
    assert.equal((await run(ctx, mark("fanqie.work.get"), { work })).title, "夜航");
    assert.equal(
      (await run(ctx, mark("fanqie.work.settings"), { work, targetWords: 1000 })).settings
        .targetWords,
      1000,
    );

    const saved = await run(ctx, mark("fanqie.chapter.save"), {
      work,
      chapter: "ch-001",
      base: "",
      body: "林川推开门。\n\n他说道：走吧。",
      title: "雨夜",
    });
    assert.equal(saved.row.status, "drafted");
    assert.equal(saved.row.title, "雨夜");
    await expectCode(
      run(ctx, "fanqie.chapter.save", { work, chapter: "ch-001", base: "rev-stale", body: "x" }),
      "storage.conflict",
    );
    const resaved = await run(ctx, "fanqie.chapter.save", {
      work,
      chapter: "ch-001",
      base: saved.revision,
      body: "林川推开门。\n\n他攥紧拳头。",
    });
    assert.notEqual(resaved.revision, saved.revision);

    assert.equal((await run(ctx, mark("fanqie.chapter.list"), { work })).rows.length, 1);
    const chapter = await run(ctx, mark("fanqie.chapter.get"), { work, chapter: "ch-001" });
    assert.match(chapter.body, /攥紧拳头/);

    const snap = await run(ctx, mark("fanqie.snapshot"), { work });
    assert.equal(snap.full, true);
    const same = await run(ctx, "fanqie.snapshot", { work, since: snap.revision });
    assert.equal(same.full, false);

    await expectCode(
      run(ctx, mark("fanqie.chapter.finalize"), { work, chapter: "ch-001" }),
      "gate.denied",
    );

    const candDir = path.join(work, "candidates", "ch-001");
    await fs.mkdir(candDir, { recursive: true });
    await fs.writeFile(path.join(candDir, "c1.md"), "# 第一章 夜雨\n\n候选正文一。");
    await fs.writeFile(path.join(candDir, "c2.md"), "# 第一章 夜雨\n\n候选正文二。");
    assert.equal(
      (await run(ctx, mark("fanqie.candidate.list"), { work, chapter: "ch-001" })).candidates
        .length,
      2,
    );
    assert.match(
      (await run(ctx, mark("fanqie.candidate.get"), { work, chapter: "ch-001", candidateId: "c1" }))
        .body,
      /候选正文一/,
    );
    await expectCode(
      run(ctx, mark("fanqie.candidate.accept"), {
        work,
        chapter: "ch-001",
        candidateId: "c1",
        base: "rev-stale",
      }),
      "storage.conflict",
    );
    const accepted = await run(ctx, "fanqie.candidate.accept", {
      work,
      chapter: "ch-001",
      candidateId: "c1",
      base: resaved.revision,
    });
    assert.ok(accepted.revision);
    assert.ok(
      (
        await run(ctx, mark("fanqie.candidate.reject"), {
          work,
          chapter: "ch-001",
          candidateId: "c2",
        })
      ).rejectedAt,
    );

    const outTxt = path.join(base, "out", "book.txt");
    const exported = await run(ctx, mark("fanqie.book.export"), {
      work,
      format: "txt",
      finalOnly: false,
      outPath: outTxt,
    });
    assert.equal(exported.chapterCount, 1);
    assert.match(await fs.readFile(outTxt, "utf8"), /候选正文一/);
    const outDocx = path.join(base, "out", "book.docx");
    await run(ctx, "fanqie.book.export", {
      work,
      format: "docx",
      finalOnly: false,
      outPath: outDocx,
    });
    assert.ok((await fs.stat(outDocx)).size > 0);
    await expectCode(
      run(ctx, "fanqie.book.export", {
        work,
        format: "txt",
        finalOnly: false,
        outPath: "relative.txt",
      }),
      "input.invalid",
    );
    await expectCode(
      run(ctx, "fanqie.book.export", {
        work,
        format: "txt",
        finalOnly: false,
        outPath: path.join(base, "escaped", "book.txt"),
      }),
      "input.invalid",
    );

    const bible = await run(ctx, mark("fanqie.bible.get"), { work });
    assert.deepEqual(bible.entities, []);
    const view = await run(ctx, mark("fanqie.bible.view"), { work, position: 1 });
    assert.equal(view.position, 1);
    const at = "2026-11-15T00:00:00.000Z";
    const proposed = await run(ctx, mark("fanqie.bible.propose"), {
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
      run(ctx, "fanqie.bible.propose", {
        work,
        ops: [{ type: "entity.upsert" }],
        from: { source: "author", at },
      }),
      "input.invalid",
    );
    assert.deepEqual(
      await run(ctx, mark("fanqie.bible.decide"), {
        work,
        id: proposed.items[0].id,
        decision: "accept",
      }),
      { ok: true },
    );
    const { asOfBible } = await importBundle("packages/fanqie/src/view/index.ts");
    const viewAfter = await run(ctx, "fanqie.bible.view", { work, position: 1 });
    assert.deepEqual(asOfBible(await run(ctx, "fanqie.bible.get", { work }), 1), viewAfter);
    const batchProposed = await run(ctx, "fanqie.bible.propose", {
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
      await run(ctx, mark("fanqie.bible.decideMany"), {
        work,
        ids: batchProposed.items.map((item) => item.id),
        decision: "accept",
      }),
      { applied: 1 },
    );
    assert.equal((await run(ctx, "fanqie.bible.get", { work })).entities.length, 1);
    assert.ok(
      Array.isArray((await run(ctx, mark("fanqie.bible.audit"), { work, upTo: 1 })).findings),
    );
    const traced = await run(ctx, mark("fanqie.bible.trace"), {
      work,
      query: "川哥",
      includeBody: true,
    });
    assert.equal(traced.matchedEntity?.id, "e-linchuan");
    assert.ok(traced.events.length >= 1);

    const lockedRes = await run(ctx, mark("fanqie.bible.updateEntityLocks"), {
      work,
      entityId: "e-linchuan",
      locked: ["左腕戴旧怀表"],
    });
    assert.deepEqual(lockedRes.locked, ["左腕戴旧怀表"]);

    const rollupRes = await run(ctx, mark("fanqie.bible.upsertRollup"), {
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

    const emptyPlan = await run(ctx, mark("fanqie.plan.get"), { work });
    assert.deepEqual(emptyPlan.volumes, []);
    const savedPlan = await run(ctx, mark("fanqie.plan.save"), {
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
    assert.equal(savedPlan.outlines.length, 1);

    const createdCh = await run(ctx, mark("fanqie.chapter.createFromOutline"), {
      work,
      position: 2,
    });
    assert.equal(createdCh.id, "ch-002");
    const ctxPreview = await run(ctx, mark("fanqie.context.preview"), {
      work,
      chapterId: "ch-002",
    });
    assert.equal(ctxPreview.outlineSource, "book-outline");
    assert.equal(ctxPreview.volumeTitle, "第一卷 迷雾航线");

    const legacyTxt = path.join(roots.fanqie, "old-sample.txt");
    await fs.writeFile(legacyTxt, "第一章 旧书开局\n\n这是导入的第一章正文内容。", "utf8");
    const previewed = await run(ctx, mark("fanqie.work.previewLegacy"), {
      root: roots.fanqie,
      sourcePath: legacyTxt,
      sourceKind: "single_txt",
    });
    assert.equal(previewed.chapterCount, 1);
    assert.equal(previewed.encoding, "utf-8");
    const imported = await run(ctx, mark("fanqie.work.importLegacy"), {
      root: roots.fanqie,
      title: "旧书导入样本",
      sourcePath: legacyTxt,
      sourceKind: "single_txt",
      grade: "standard",
      chapterStatus: "drafted",
    });
    assert.equal(imported.chapterCount, 1);

    await expectCode(
      run(ctx, mark("fanqie.reference.bind"), { work, sourceId: "s1" }),
      "input.not_found",
    );
    const analyses = path.join(roots.library, "analyses", "s1");
    await fs.mkdir(analyses, { recursive: true });
    await fs.writeFile(
      path.join(analyses, "cards.json"),
      JSON.stringify([
        { id: "k1", title: "钩子", category: "节奏", pattern: "p", example: "e", usage: "u" },
      ]),
    );
    const bound = await run(ctx, "fanqie.reference.bind", { work, sourceId: "s1" });
    assert.equal(bound.boundCount, 1);
    assert.match(await fs.readFile(path.join(work, "plan", "references.json"), "utf8"), /"k1"/);
  });
});

test("头条、方案与拆书库命令分派覆盖全部 58 条契约命令", async () => {
  await withTempDir("zz-cmd-tt-", async (base) => {
    const { roots, ctx, dissectCalls } = await setupCommands(base);

    // 头条命令
    await expectCode(
      run(ctx, mark("toutiao.article.create"), {
        root: roots.toutiao,
        genre: "不存在的体裁",
        driver: "账本型",
      }),
      "input.invalid",
    );
    const { articleDir } = await run(ctx, "toutiao.article.create", {
      root: roots.toutiao,
      genre: "短图文",
      driver: "账本型",
    });
    assert.equal(
      (await run(ctx, mark("toutiao.articles"), { root: roots.toutiao })).rows.length,
      1,
    );
    assert.deepEqual(
      await run(ctx, mark("toutiao.source.register"), {
        articleDir,
        sourceId: "s1",
        kind: "paste",
        content: "养老金上调 2%。",
      }),
      { sourceId: "s1" },
    );
    await expectCode(
      run(ctx, "toutiao.source.register", {
        articleDir,
        sourceId: "../x",
        kind: "paste",
        content: "x",
      }),
      "input.invalid",
    );

    assert.deepEqual(await run(ctx, mark("toutiao.draft.get"), { articleDir }), {
      file: "",
      title: "",
      body: "",
      revision: "",
    });
    const draft1 = await run(ctx, mark("toutiao.draft.save"), {
      articleDir,
      title: "退休金到手多少",
      body: "第一版正文。",
    });
    assert.equal(path.basename(draft1.draftPath), "rev-001.md");
    assert.deepEqual(await run(ctx, "toutiao.draft.get", { articleDir }), {
      file: "rev-001.md",
      title: "退休金到手多少",
      body: "第一版正文。",
      revision: draft1.revision,
    });
    const draft2 = await run(ctx, "toutiao.draft.save", {
      articleDir,
      body: "第二版正文。",
      revision: draft1.revision,
    });
    assert.equal(path.basename(draft2.draftPath), "rev-002.md");
    await expectCode(
      run(ctx, "toutiao.draft.save", { articleDir, body: "过期", revision: draft1.revision }),
      "storage.conflict",
    );

    const outMd = path.join(base, "out", "article.md");
    const exported = await run(ctx, mark("toutiao.article.export"), {
      articleDir,
      outPath: outMd,
      format: "md",
    });
    assert.equal(exported.outPath, outMd);
    assert.match(await fs.readFile(outMd, "utf8"), /第二版正文/);

    await expectCode(
      run(ctx, mark("toutiao.article.transition"), { articleDir, to: "已交稿" }),
      "gate.denied",
    );
    assert.equal(
      (await run(ctx, "toutiao.article.transition", { articleDir, to: "待验收" })).status,
      "待验收",
    );
    await run(ctx, "toutiao.article.transition", { articleDir, to: "已验收" });
    await expectCode(
      run(ctx, "toutiao.article.transition", { articleDir, to: "已交稿" }),
      "gate.denied",
    );
    const draft3 = await run(ctx, "toutiao.draft.save", {
      articleDir,
      title: "退休金到手多少",
      body: "终稿正文。",
      revision: draft2.revision,
    });
    assert.equal(
      JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8")).status,
      "初稿待改",
    );
    await expectCode(
      run(ctx, "toutiao.article.deliver", {
        articleDir,
        title: "退休金到手多少",
        body: "终稿正文。",
      }),
      "gate.denied",
    );
    await run(ctx, "toutiao.article.transition", { articleDir, to: "待验收" });
    await run(ctx, "toutiao.article.transition", { articleDir, to: "已验收" });
    await fs.writeFile(path.join(articleDir, "card.json"), "{}");
    await expectCode(
      run(ctx, "toutiao.article.deliver", {
        articleDir,
        title: "退休金到手多少",
        body: "终稿正文。",
      }),
      "input.invalid",
    );
    await fs.rm(path.join(articleDir, "card.json"));
    const delivered = await run(ctx, mark("toutiao.article.deliver"), {
      articleDir,
      title: "退休金到手多少",
      body: "终稿正文。",
    });
    assert.match(
      await fs.readFile(delivered.deliveryPath, "utf8"),
      /——AI 到此止步。是否采用、何时发布由你决定。\n$/,
    );
    await expectCode(
      run(ctx, "toutiao.draft.save", {
        articleDir,
        body: "交稿后篡改。",
        revision: draft3.revision,
      }),
      "gate.denied",
    );

    const ledgerPath = path.join(roots.toutiao, "ledger.csv");
    const empty = await run(ctx, mark("toutiao.ledger.show"), { ledgerPath });
    assert.equal(empty.total, 0);
    const cardPath = path.join(articleDir, "card.json");
    await expectCode(
      run(ctx, mark("toutiao.ledger.add"), { cardPath, ledgerPath }),
      "input.not_found",
    );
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
    const added = await run(ctx, "toutiao.ledger.add", { cardPath, ledgerPath, articleId });
    assert.equal(added.row.主标题, "退休金到手多少");
    await expectCode(
      run(ctx, mark("toutiao.ledger.status"), { title: "不存在的标题", to: "已交稿", ledgerPath }),
      "input.not_found",
    );
    const moved = await run(ctx, "toutiao.ledger.status", {
      title: "退休金到手多少",
      to: "已交稿",
      ledgerPath,
      articleId,
    });
    assert.equal(moved.row.状态, "已交稿");
    await expectCode(
      run(ctx, mark("toutiao.metrics.import"), { articleId, metricsJson: "[]", ledgerPath }),
      "input.invalid",
    );
    const imported = await run(ctx, "toutiao.metrics.import", {
      articleId,
      metricsJson: JSON.stringify([{ 日期: "2026-11-15", 阅读: "100" }]),
      ledgerPath,
    });
    assert.equal(imported.row.阅读, "100");
    assert.equal((await run(ctx, "toutiao.ledger.show", { ledgerPath, last: 5 })).total, 1);
    await expectCode(
      run(ctx, "toutiao.ledger.show", { ledgerPath: path.join(base, "outside.csv") }),
      "input.invalid",
    );

    // 方案命令
    const listed = await run(ctx, mark("profiles.list"), { mode: "fanqie" });
    assert.equal(listed.active, "default");
    assert.ok(listed.profiles.some((p) => p.id === "default" && p.builtin));
    const detail = await run(ctx, mark("profiles.detail"), { mode: "fanqie" });
    assert.ok(detail.files.some((f) => f.id === "write-chapter.md"));
    const method = await run(ctx, mark("profiles.method"), {
      mode: "fanqie",
      id: "write-chapter.md",
    });
    assert.equal(method.method.from, "builtin");
    await expectCode(
      run(ctx, mark("profiles.save"), {
        mode: "fanqie",
        profile: "default",
        id: "write-chapter.md",
        text: "x",
      }),
      "gate.denied",
    );
    const { profile } = await run(ctx, mark("profiles.create"), {
      mode: "fanqie",
      name: "我的方案",
      note: "试用",
    });
    assert.deepEqual(
      await run(ctx, "profiles.save", {
        mode: "fanqie",
        profile,
        id: "write-chapter.md",
        text: "改过的方法",
      }),
      { saved: true },
    );
    const changed = await run(ctx, "profiles.method", {
      mode: "fanqie",
      profile,
      id: "write-chapter.md",
    });
    assert.equal(changed.method.text, "改过的方法");
    assert.ok(changed.base_text);
    assert.deepEqual(
      await run(ctx, mark("profiles.reset"), { mode: "fanqie", profile, id: "write-chapter.md" }),
      { reset: true },
    );
    assert.equal(
      (await run(ctx, "profiles.method", { mode: "fanqie", profile, id: "write-chapter.md" }))
        .method.text,
      method.method.text,
    );
    assert.deepEqual(
      await run(ctx, mark("profiles.rename"), { mode: "fanqie", profile, name: "新名字" }),
      { profile },
    );
    assert.deepEqual(await run(ctx, mark("profiles.use"), { mode: "fanqie", profile }), {
      profile,
    });
    await expectCode(
      run(ctx, mark("profiles.delete"), { mode: "fanqie", profile, confirm: false }),
      "gate.denied",
    );
    assert.deepEqual(
      await run(ctx, "profiles.delete", { mode: "fanqie", profile, confirm: true }),
      {
        deleted: true,
      },
    );
    await expectCode(
      run(ctx, "profiles.use", { mode: "toutiao", profile: "missing" }),
      "input.not_found",
    );

    // 轻量增量方案：继承内置风格包并按需读写/重置覆盖文件
    const { profile: overlayId } = await run(ctx, "profiles.create", {
      mode: "fanqie",
      name: "都市微调",
      base: "urban-fast",
      overlay: true,
    });
    const overlayDetail = await run(ctx, "profiles.detail", {
      mode: "fanqie",
      profile: overlayId,
    });
    assert.ok(overlayDetail.files.some((f) => f.id === "style-pack.md"));
    assert.ok(overlayDetail.files.some((f) => f.id === "write-chapter.md" && !f.modified));
    const inheritedMethod = await run(ctx, "profiles.method", {
      mode: "fanqie",
      profile: overlayId,
      id: "style-pack.md",
    });
    assert.equal(inheritedMethod.method.from, "builtin");
    await run(ctx, "profiles.save", {
      mode: "fanqie",
      profile: overlayId,
      id: "style-pack.md",
      text: "# 覆盖版风格包\n\n## 一、节拍与冲突密度\n自定义节拍\n",
    });
    const overriddenDetail = await run(ctx, "profiles.detail", {
      mode: "fanqie",
      profile: overlayId,
    });
    assert.equal(overriddenDetail.files.find((f) => f.id === "style-pack.md")?.modified, true);
    await run(ctx, "profiles.reset", {
      mode: "fanqie",
      profile: overlayId,
      id: "style-pack.md",
    });
    const resetDetail = await run(ctx, "profiles.detail", {
      mode: "fanqie",
      profile: overlayId,
    });
    assert.equal(resetDetail.files.find((f) => f.id === "style-pack.md")?.modified, false);
    await run(ctx, "profiles.delete", { mode: "fanqie", profile: overlayId, confirm: true });

    // 拆书库命令
    const meta = await run(ctx, mark("library.import"), {
      libraryRoot: roots.library,
      id: "s1",
      title: "样书",
      content: "第一章 开端",
    });
    assert.equal(meta.id, "s1");
    const libList = await run(ctx, mark("library.list"), { libraryRoot: roots.library });
    assert.equal(libList.sources.length, 2);
    assert.equal(libList.sources[0].builtin, true);
    assert.equal(
      libList.sources.some((s) => s.id === "s1"),
      true,
    );
    assert.deepEqual(
      (await run(ctx, mark("library.cards"), { libraryRoot: roots.library, sourceId: "s1" })).cards,
      [],
    );
    const saved = await run(ctx, mark("library.cards.save"), {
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
    assert.equal(saved.cards.length, 1);
    assert.equal(saved.cards[0].quoteStatus, "verified");
    const createdWork = await run(ctx, "fanqie.work.create", {
      root: roots.fanqie,
      title: "技法绑定验证书",
      premise: "测试",
      grade: "economy",
      scale: "short",
    });
    assert.equal(
      (await run(ctx, "fanqie.work.get", { work: createdWork.workPath })).scale,
      "short",
    );
    await run(ctx, "fanqie.chapter.save", {
      work: createdWork.workPath,
      chapter: "ch-001",
      base: "",
      body: "一",
    });
    await run(ctx, "fanqie.chapter.save", {
      work: createdWork.workPath,
      chapter: "ch-002",
      base: "",
      body: "二",
    });
    const mergeRes = await run(ctx, mark("fanqie.chapter.merge"), {
      work: createdWork.workPath,
      chapterIds: ["ch-001", "ch-002"],
      title: "首二合并",
    });
    assert.equal(mergeRes.keptChapterId, "ch-001");
    assert.deepEqual(mergeRes.removedChapterIds, ["ch-002"]);
    await run(ctx, "fanqie.reference.bind", {
      work: createdWork.workPath,
      sourceId: "s1",
      cardIds: ["card-1"],
    });
    const refList = await run(ctx, mark("fanqie.reference.list"), { work: createdWork.workPath });
    assert.equal(refList.bindings.length, 1);
    await expectCode(
      run(ctx, mark("library.dissect"), {
        libraryRoot: roots.library,
        sourceId: "s1",
        title: "样书",
      }),
      "model.auth",
    );
    assert.equal(dissectCalls[0].kind, "library.dissect");

    // 覆盖契约中全部 58 条命令并拦截未知/非法参数
    const all = Object.keys(desk.COMMAND_POLICY);
    assert.equal(all.length, 58);
    for (const command of all) assert.equal(desk.isWorkbenchCommand(command), true, command);
    assert.deepEqual(
      all.filter((c) => !covered.has(c)),
      [],
    );
    await expectCode(run(ctx, "fanqie.chapter.delete", {}), "input.invalid");
    await expectCode(run(ctx, "fanqie.chapter.get", { work: "x" }), "input.invalid");
  });
});

test("流水线端到端：番茄章节、中断恢复与头条文章双切角草稿+质检持久化", async () => {
  await withTempDir("zz-pipe-fq-", async (base) => {
    const clock = createFakeClock();
    const ctx = commandCtx(base, clock);
    await fs.mkdir(path.join(base, "长篇"), { recursive: true });
    const { workPath } = await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: { root: path.join(base, "长篇"), title: "夜航", premise: "", grade: "economy" },
      },
      ctx,
    );
    const previousBody = "前章衔接唯一句，林川把信藏进雨衣。";
    await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.chapter.save",
        input: { work: workPath, chapter: "ch-001", base: "", body: previousBody },
      },
      ctx,
    );
    const port = createFakeModelPort([fanqieAnswer], { repeatLast: true });
    const { workflow, events } = pipelineServices(base, port, clock);
    const target = { mode: "fanqie", path: workPath };

    const request = { chapterId: "ch-002", grade: "economy", targetWords: 500, note: "雨夜码头" };
    const [first, duplicate] = await Promise.allSettled([
      workflow.startAndWait(target, "fanqie.chapter", request),
      workflow.start(target, "fanqie.chapter", request),
    ]);
    assert.equal(first.status, "fulfilled");
    assert.equal(duplicate.status, "rejected");
    assert.equal(duplicate.reason.code, "gate.denied");
    const detail = first.value;
    assert.equal(detail.state, "awaiting-author", JSON.stringify(detail.error ?? {}));
    const stepIds = detail.steps.map((s) => s.id);
    assert.deepEqual(stepIds, ["prepare", "beats", "draft-0", "gate", "review"]);
    assert.ok(detail.steps.find((s) => s.id === "draft-0").methodHash);
    assert.ok(port.calls.some((req) => req.user.includes(previousBody)));
    assert.ok(port.calls.some((req) => req.system.length > 0));

    const candidate = await fs.readFile(
      path.join(workPath, "candidates", "ch-002", `${detail.id}.md`),
      "utf8",
    );
    assert.match(candidate, /^# 第二章 夜码头/);
    await assert.rejects(fs.stat(path.join(workPath, "chapters", "ch-002.md")), { code: "ENOENT" });
    assert.equal(events.filter((e) => e.kind === "run").at(-1).run.state, "awaiting-author");

    const restarted = pipelineServices(base, port, clock).workflow;
    const history = await restarted.history(target);
    assert.equal(history.length, 1);
    await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.candidate.accept",
        input: { work: workPath, chapter: "ch-002", candidateId: detail.id, base: "" },
      },
      ctx,
    );
    await desk.dispatchWorkbenchCommand(
      { command: "fanqie.chapter.finalize", input: { work: workPath, chapter: "ch-002" } },
      ctx,
    );
    const finalized = await desk.dispatchWorkbenchCommand(
      { command: "fanqie.chapter.get", input: { work: workPath, chapter: "ch-002" } },
      ctx,
    );
    assert.equal(finalized.status, "final");
    const edited = await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.chapter.save",
        input: {
          work: workPath,
          chapter: "ch-002",
          base: finalized.revision,
          body: `${finalized.body}新段落。`,
        },
      },
      ctx,
    );
    assert.equal(edited.row.status, "drafted");
    const reviewed = await workflow.startAndWait(target, "fanqie.review", { chapterId: "ch-002" });
    assert.equal(reviewed.state, "awaiting-author");
    await workflow.decide({ target, runId: reviewed.id }, "apply");
    const chapter = await desk.dispatchWorkbenchCommand(
      { command: "fanqie.chapter.get", input: { work: workPath, chapter: "ch-002" } },
      ctx,
    );
    assert.equal(chapter.status, "reviewed");
    const discarded = await restarted.decide({ runId: detail.id, target }, "discard");
    assert.equal(discarded.state, "discarded");

    await assert.rejects(
      workflow.start(target, "fanqie.unknown", {}),
      (err) => err.code === "input.invalid",
    );
  });

  await withTempDir("zz-pipe-int-", async (base) => {
    const clock = createFakeClock();
    const ctx = commandCtx(base, clock);
    await fs.mkdir(path.join(base, "长篇"), { recursive: true });
    const { workPath } = await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: { root: path.join(base, "长篇"), title: "断点", premise: "", grade: "economy" },
      },
      ctx,
    );
    const target = { mode: "fanqie", path: workPath };
    const authError = Object.assign(new Error("401 Unauthorized"), { status: 401 });
    const failing = pipelineServices(
      base,
      createFakeModelPort([{ error: authError }], { repeatLast: true }),
      clock,
    );
    const failed = await failing.workflow.startAndWait(target, "fanqie.chapter", {
      chapterId: "ch-001",
      grade: "economy",
      targetWords: 500,
    });
    assert.equal(failed.state, "failed");
    assert.equal(failed.error.code, "model.auth");

    const stuck = { ...failed, id: "run-stuck", state: "running", error: undefined, steps: [] };
    delete stuck.error;
    await failing.runs.save(stuck);
    const recovered = pipelineServices(
      base,
      createFakeModelPort([fanqieAnswer], { repeatLast: true }),
      clock,
    ).workflow;
    const interrupted = await recovered.recoverInterrupted();
    assert.deepEqual(
      interrupted.map((r) => [r.id, r.state, r.reason]),
      [["run-stuck", "paused", "interrupted"]],
    );
    const resumed = await recovered.control({ runId: "run-stuck", target }, "resume");
    assert.equal(resumed.state, "running");
    for (let i = 0; i < 40; i++) {
      const latest = await recovered.get({ runId: "run-stuck", target });
      if (latest.state !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  });

  await withTempDir("zz-pipe-tt-", async (base) => {
    const clock = createFakeClock();
    const ctx = commandCtx(base, clock);
    const toutiaoRoot = path.join(base, "头条");
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const { articleDir } = await desk.dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: { root: toutiaoRoot, genre: "短图文", driver: "账本型" },
      },
      ctx,
    );
    await desk.dispatchWorkbenchCommand(
      {
        command: "toutiao.source.register",
        input: { articleDir, sourceId: "s1", kind: "paste", content: "2026 年基本养老金上调 2%。" },
      },
      ctx,
    );
    const profileDir = path.join(ROOT, "packages/toutiao/profiles/default");
    const motifs = ["数字反差", "身份点名", "时间坐标"];
    const titles = [
      "养老金上调后每月到手多少",
      "退休金涨了这笔账怎么算",
      "上调2%落到你手里是多少",
      "今年养老金调整看这三点",
      "临近退休的人先看这笔账",
    ].map((text, i) => ({ text, motif: motifs[i % 3] }));
    const article = [
      `# ${titles[0].text}`,
      "",
      "## 先算账",
      "",
      "今年基本养老金上调 2%，按月领 3000 元算，每月多 60 元。邻居老周前两天去银行打流水，拿着存折一行行对了一遍，发现高龄倾斜那一块也一起补进去了。",
      "",
      "不少临近退休的职工关心工龄挂钩怎么算，按各地往年挂钩办法，缴费满三十年与满十五年拉开的差距，往往比定额调整更明显。",
      "",
      "## 再看细则",
      "",
      "各地方案陆续公布，补发通常从今年一月起算，六七月前后一次打进社保卡。具体到账日期仍以当地人社通知为准，建议先核对银行卡金融功能是否激活。",
      "",
      "你家今年这笔调整算下来多了多少，欢迎在评论区聊聊。",
    ].join("\n");
    const answer = (req) => {
      const tail = req.user.slice(-400);
      if (req.user.includes('"blueprint"') && req.user.includes('"title"')) {
        return {
          text: JSON.stringify({
            card: {
              主问题: "上调后到手多少",
              核心事实: ["基本养老金上调2%"],
              读者: "临近退休职工",
              内容线: "资讯线",
              垂类: "民生社保",
            },
            title: { main: titles[0], alternatives: titles.slice(1) },
            blueprint: {
              openingStyle: "算账开头",
              endingStyle: "提醒结尾",
              sections: [
                { heading: "先算账", question: "多多少", action: "举例" },
                { heading: "再看细则", question: "何时到账", action: "提醒核对" },
              ],
            },
          }),
        };
      }
      if (tail.includes('"claims"')) return { text: JSON.stringify({ claims: [] }) };
      if (tail.includes("Markdown 正文")) return { text: article };
      return {
        error: Object.assign(new Error(`unexpected stage prompt: ${req.user.slice(-80)}`), {
          status: 400,
        }),
      };
    };
    const port = createFakeModelPort([answer], { repeatLast: true });
    const { workflow } = pipelineServices(base, port, clock, {
      prepareRequest: (kind, request) => ({
        ...request,
        profileDir,
        ledgerPath: path.join(toutiaoRoot, "ledger.csv"),
      }),
    });
    const meta = JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8"));
    const detail = await workflow.startAndWait(
      { mode: "toutiao", path: articleDir },
      "toutiao.article",
      {
        articleId: meta.id,
        genre: "短图文",
        driver: "账本型",
        draftCount: 2,
      },
    );
    assert.equal(detail.state, "awaiting-author", JSON.stringify(detail.error ?? {}));
    const stepIds = detail.steps.map((s) => s.id);
    for (const id of ["source", "rules-limits", "plan", "draft-0", "draft-1", "qa"]) {
      assert.ok(stepIds.includes(id), `missing step ${id}: ${stepIds.join(",")}`);
    }
    const qa = detail.steps.find((s) => s.id === "qa").output;
    assert.equal(typeof qa.overall, "number");
    const draft = await fs.readFile(path.join(articleDir, "drafts", `rev-${detail.id}.md`), "utf8");
    assert.match(draft, /^# 养老金上调后每月到手多少/);
    const altDraft = await fs.readFile(
      path.join(articleDir, "drafts", "alternates", `rev-${detail.id}-alt-1.md`),
      "utf8",
    );
    assert.match(altDraft, /^# 养老金上调后每月到手多少/);
    const qaReport = JSON.parse(await fs.readFile(path.join(articleDir, "qa-report.json"), "utf8"));
    assert.equal(qaReport.overall, qa.overall);
    const after = JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8"));
    assert.equal(after.status, "待验收");

    // Wave 2: overlay profile creation, stage-map validation, def.recover, and workflow.rerunFrom
    const overlayCreated = await desk.dispatchWorkbenchCommand(
      {
        command: "profiles.create",
        input: { mode: "fanqie", name: "轻量覆盖方案", overlay: true },
      },
      ctx,
    );
    await assert.rejects(
      () =>
        desk.dispatchWorkbenchCommand(
          {
            command: "profiles.save",
            input: {
              mode: "fanqie",
              profile: overlayCreated.profile,
              id: "stage-map.json",
              text: JSON.stringify({
                "fanqie.chapter.draft": { take: [{ file: "missing-file.md" }] },
              }),
            },
          },
          ctx,
        ),
      (err) => desk.isAppError(err, "input.invalid"),
    );

    await fs.mkdir(path.join(base, "长篇"), { recursive: true });
    const { workPath: fanqieWorkDir } = await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: {
          root: path.join(base, "长篇"),
          title: "测试作品",
          premise: "雨夜疑云",
          grade: "economy",
        },
      },
      ctx,
    );
    const seenDraftNotes = [];
    let rerunStageCalls = 0;
    const rerunPort = createFakeModelPort(
      [
        (req) => {
          rerunStageCalls += 1;
          const tail = req.user.slice(-180);
          if (tail.includes("<<<END>>>")) {
            seenDraftNotes.push(req.user);
            return {
              text:
                "# 雨夜查账\n\n" +
                "林川推开账房铁门，“这笔旧账今天必须算清。”他核对昨夜遗留票据。\n\n".repeat(16) +
                "<<<END>>>",
            };
          }
          if (tail.includes('"scenes"')) {
            return {
              text: JSON.stringify({
                scenes: [{ title: "雨夜", goal: "查账", conflict: "阻拦" }],
              }),
            };
          }
          if (tail.includes('"verdict"')) {
            return { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) };
          }
          return { text: "" };
        },
      ],
      { repeatLast: true },
    );
    const rerunSvc = pipelineServices(base, rerunPort, clock);
    const firstRef = await rerunSvc.workflow.startAndWait(
      { mode: "fanqie", path: fanqieWorkDir },
      "fanqie.chapter",
      { chapterId: "ch-001", note: "初始要求", targetWords: 500 },
    );
    assert.equal(firstRef.state, "awaiting-author", JSON.stringify(firstRef.error ?? {}));
    const callsAfterFirst = rerunStageCalls;
    const rerunRef = await rerunSvc.workflow.rerunFrom(
      { runId: firstRef.id, target: { mode: "fanqie", path: fanqieWorkDir } },
      { fromStageId: "draft", steeringNote: "补充压迫感" },
    );
    for (let i = 0; i < 40; i++) {
      const cur = await rerunSvc.workflow.get(rerunRef);
      if (cur && cur.state !== "running") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const rerunDetail = await rerunSvc.workflow.get(rerunRef);
    assert.equal(rerunDetail.state, "awaiting-author", JSON.stringify(rerunDetail.error ?? {}));
    assert.ok(seenDraftNotes.at(-1).includes("补充压迫感"));
    assert.ok(
      rerunStageCalls - callsAfterFirst < callsAfterFirst,
      "rerunFrom should skip prior beats LLM call",
    );

    // def.recover() fast-path on already-delivered paused run
    const markerDir = path.join(fanqieWorkDir, "candidates", "ch-001");
    const savedDetail = await rerunSvc.runs.get(
      { mode: "fanqie", path: fanqieWorkDir },
      firstRef.id,
    );
    await rerunSvc.runs.save({
      ...savedDetail,
      state: "paused",
      stateHistory: [
        ...savedDetail.stateHistory,
        { to: "paused", reason: "author-stop", at: clock.iso() },
      ],
    });
    const beforeRecoverCalls = rerunStageCalls;
    const resumedSummary = await rerunSvc.workflow.control(
      { runId: firstRef.id, target: { mode: "fanqie", path: fanqieWorkDir } },
      "resume",
    );
    assert.equal(resumedSummary.state, "awaiting-author");
    assert.equal(
      rerunStageCalls,
      beforeRecoverCalls,
      "recover()==='delivered' must not re-invoke model",
    );
    assert.ok((await fs.stat(path.join(markerDir, `${firstRef.id}.marker.json`))).isFile());
  });
});
