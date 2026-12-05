import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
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
    skills: {
      builtin: (mode) => path.join(ROOT, "packages", mode, "skills"),
      userDir: path.join(base, "state", "skills"),
    },
    exportDir: path.join(base, "out"),
  };
  return { base, root, roots, ctx };
}

const succeededCommands = new Set();
const erroredCommands = new Set();

const run = async (ctx, command, input) => {
  try {
    const result = await desk.dispatchWorkbenchCommand({ command, input }, ctx);
    succeededCommands.add(command);
    return result;
  } catch (err) {
    erroredCommands.add(command);
    throw err;
  }
};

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

  // V4.0 严格校验 engine 配置，拒绝已移除的旧版预算键 inputBudget/runBudget/moneyCap
  assert.throws(
    () =>
      desk.parseSettings({
        ...desk.DEFAULT_SETTINGS,
        engine: {
          ...desk.DEFAULT_SETTINGS.engine,
          inputBudget: 8000,
        },
      }),
    (err) => desk.isAppError(err, "input.invalid"),
  );
  assert.equal(desk.DEFAULT_SETTINGS.engine.collaborationMode, "standard");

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
    const circular = { self: null };
    circular.self = circular;
    await diag.export(outFile, {
      apiKey: "sk-must-not-appear",
      passcode: "lan-secret-123",
      circular,
      err: new Error(
        "failed at file:///C:/Users/bob/proj?key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234",
      ),
      note: [
        "failed at C:/Users/alice/secret.txt",
        "UNC \\\\fileserver\\share\\draft.md",
        "JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890",
        "zhipu 1234567890abcdef12345678.AbCdEfGhIjKlMnOp",
        "ghp_abcdefghijklmnopqrstuvwxyz123456",
        "Basic dXNlcjpwYXNzMTIzNDU=",
        "https://alice:topsecret@api.example.com/v1?api_key=my_query_secret",
        "zhizhang_session=deadbeef12345678",
        "rk-anothersecret99",
        '{"x-api-key": "quotedJsonSecret999"}',
        'api_key="quotedEqSecret888"',
        "Error at C:\\Users\\John Doe\\Novels\\secret.md with code 500",
      ].join(" | "),
    });
    const exportedText = await fs.readFile(outFile, "utf8");
    for (const leaked of [
      "sk-secret12345678",
      "sk-must-not-appear",
      "lan-secret-123",
      "rk-anothersecret99",
      "abcdef123456",
      "C:\\Users\\bob",
      "C:/Users/alice",
      "\\\\fileserver\\share",
      "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234",
      "eyJhbGciOiJIUzI1NiJ9",
      "1234567890abcdef12345678.AbCdEfGhIjKlMnOp",
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
      "dXNlcjpwYXNzMTIzNDU=",
      "topsecret",
      "my_query_secret",
      "deadbeef12345678",
      "quotedJsonSecret999",
      "quotedEqSecret888",
      "John Doe",
      "Novels",
      "secret.md",
      "should-drop-text",
    ]) {
      assert.equal(exportedText.includes(leaked), false, `诊断包泄露了敏感片段：${leaked}`);
    }
  });

  // saveModels 设置写盘失败时回滚 secrets.bin 与内存态；加密不可用时 reset 清理遗留 secrets.bin
  await withTempDir("zz-cfg-atomic-", async (dir) => {
    const cipher = {
      available: () => true,
      encrypt: (v) => `enc:${v}`,
      decrypt: (v) => v.replace(/^enc:/, ""),
    };
    const cfg = await desk.createConfigService({ stateRoot: dir, cipher });
    await cfg.saveModels({
      connections: [
        {
          id: "c1",
          label: "旧端",
          provider: "openai-compatible",
          api: "openai-completions",
          baseUrl: "https://old.example.com/v1",
          contextWindow: 128000,
          maxTokens: 4096,
          keyless: false,
          apiKey: "old-secret-key",
        },
      ],
      roles: { primary: { connection: "c1", model: "m1" } },
    });
    assert.equal(cfg.apiKey("c1"), "old-secret-key");

    // 制造 settings.json 写入失败：把 settings.json 替换为同名目录（atomicWrite 重命名必失败）
    const settingsPath = path.join(dir, "settings.json");
    await fs.rm(settingsPath, { force: true });
    await fs.mkdir(settingsPath);
    await assert.rejects(() =>
      cfg.saveModels({
        connections: [
          {
            id: "c1",
            label: "新端",
            provider: "openai-compatible",
            api: "openai-completions",
            baseUrl: "https://new.example.com/v1",
            contextWindow: 128000,
            maxTokens: 4096,
            keyless: false,
            apiKey: "new-secret-key",
          },
        ],
        roles: { primary: { connection: "c1", model: "m2" } },
      }),
    );
    // 内存密钥与磁盘 secrets.bin 均保持旧密钥，未发生错发/漂移
    assert.equal(cfg.apiKey("c1"), "old-secret-key");
    const diskSecrets = await fs.readFile(path.join(dir, "secrets.bin"), "utf8");
    assert.match(diskSecrets, /enc:old-secret-key/);
    assert.doesNotMatch(diskSecrets, /new-secret-key/);

    // 清理目录后模拟加密不可用期间 reset()，必须删除磁盘 secrets.bin
    await fs.rm(settingsPath, { recursive: true, force: true });
    const unavailableCfg = await desk.createConfigService({
      stateRoot: dir,
      cipher: { available: () => false, encrypt: () => "", decrypt: () => "" },
    });
    assert.ok(unavailableCfg.issue());
    await unavailableCfg.reset();
    await assert.rejects(() => fs.stat(path.join(dir, "secrets.bin")));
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

    assert.equal((await desk.fanqieCommands.listWorks(roots.fanqie)).length, 1);
    assert.equal((await desk.fanqieCommands.getWork(work)).title, "夜航");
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

    const snap = await run(ctx, mark("fanqie.snapshot"), { work });
    assert.equal(snap.full, true);
    assert.equal(snap.rows.length, 1);
    const chapter = await run(ctx, mark("fanqie.chapter.get"), { work, chapter: "ch-001" });
    assert.match(chapter.body, /攥紧拳头/);
    const same = await run(ctx, "fanqie.snapshot", { work, since: snap.revision });
    assert.equal(same.full, false);
    const histList = await run(ctx, mark("fanqie.chapter.history"), { work, chapter: "ch-001" });
    assert.equal(histList.snapshots.length, 1);
    const histSnap = await run(ctx, "fanqie.chapter.history", {
      work,
      chapter: "ch-001",
      snapshot: histList.snapshots[0].fileName,
    });
    assert.match(histSnap.body ?? "", /说道：走吧/);

    // requireEditorPass 开启时，drafted 章节不可直接定稿；需先 fanqie.chapter.review(pass)
    await run(ctx, "fanqie.work.settings", { work, requireEditorPass: true });
    // 缺少 base 版本基线时直接被契约拒绝
    await expectCode(
      run(ctx, "fanqie.chapter.finalize", { work, chapter: "ch-001" }),
      "input.invalid",
    );
    await expectCode(
      run(ctx, mark("fanqie.chapter.finalize"), {
        work,
        chapter: "ch-001",
        base: chapter.revision,
      }),
      "gate.denied",
    );
    const reviewed = await run(ctx, mark("fanqie.chapter.review"), {
      work,
      chapter: "ch-001",
      verdict: "pass",
      base: chapter.revision,
    });
    assert.equal(reviewed.status, "reviewed");
    assert.equal(reviewed.verdict, "pass");
    const finalized = await run(ctx, "fanqie.chapter.finalize", {
      work,
      chapter: "ch-001",
      base: reviewed.revision,
    });
    assert.equal(finalized.status, "final");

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
      base: reviewed.revision,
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
    const exported = await desk.fanqieCommands.exportWorkTxt(work, {
      onlyFinal: false,
      outPath: outTxt,
    });
    assert.equal(exported.chapterCount, 1);
    assert.match(await fs.readFile(outTxt, "utf8"), /候选正文一/);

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
      { applied: 1, accepted: batchProposed.items.map((item) => item.id), skipped: [] },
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

test("头条、技能与拆书库命令分派覆盖全部 51 条契约命令", async () => {
  await withTempDir("zz-cmd-tt-", async (base) => {
    const { roots, ctx } = await setupCommands(base);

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

    // 技能命令（V4.0 SKILL.md 体系）
    const listedSkills = await run(ctx, mark("skills.list"), { mode: "fanqie" });
    assert.ok(listedSkills.skills.length >= 8);
    assert.ok(listedSkills.styles.length >= 3);
    const skillDetail = await run(ctx, mark("skills.get"), {
      mode: "fanqie",
      skillId: "write-chapter",
    });
    assert.equal(skillDetail.skill.id, "write-chapter");
    assert.ok(skillDetail.content.length > 50);

    const forkedSkill = await run(ctx, mark("skills.fork"), {
      mode: "fanqie",
      sourceId: "write-chapter",
      targetId: "my-write-skill",
    });
    assert.equal(forkedSkill.skill.id, "my-write-skill");
    assert.equal(forkedSkill.skill.source, "user");

    const updatedMd = [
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
    ].join("\n");
    const savedSkill = await run(ctx, mark("skills.save"), {
      mode: "fanqie",
      skillId: "my-write-skill",
      content: updatedMd,
    });
    assert.equal(savedSkill.skill.name, "我的写章技能");
    assert.deepEqual(
      await run(ctx, mark("skills.delete"), { mode: "fanqie", skillId: "my-write-skill" }),
      { deleted: true },
    );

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
    const emptyLibCards = await run(ctx, mark("library.cards"), {
      libraryRoot: roots.library,
      sourceId: "s1",
    });
    assert.deepEqual(emptyLibCards.cards, []);
    const builtinSource = libList.sources.find((s) => s.builtin);
    assert.ok(builtinSource);
    const builtinLibCards = await run(ctx, "library.cards", {
      libraryRoot: roots.library,
      sourceId: builtinSource.id,
    });
    assert.ok(builtinLibCards.symptomIndex && Object.keys(builtinLibCards.symptomIndex).length > 0);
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
    assert.equal((await desk.fanqieCommands.getWork(createdWork.workPath)).scale, "short");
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

    // fanqie.plan.promote 命令（暂存后原子晋升）
    const stagedPlan = await desk.fanqieCommands.stagePlanProposal(
      createdWork.workPath,
      {
        proposalId: "prop-cmd-1",
        summary: "命令分派晋升验证",
        outlines: [
          {
            position: 1,
            title: "晋升章纲",
            synopsis: "测试梗概",
            conflict: "冲突",
            hook: "钩子",
          },
        ],
      },
      ctx.locks,
      ctx.clock,
    );
    const promoted = await run(ctx, mark("fanqie.plan.promote"), {
      work: createdWork.workPath,
      proposalId: stagedPlan.proposalId,
    });
    assert.ok(promoted);
    const planAfterPromote = await run(ctx, "fanqie.plan.get", { work: createdWork.workPath });
    assert.equal(planAfterPromote.outlines.length, 1);

    // 覆盖契约中全部 51 条命令并拦截未知/非法参数
    const all = Object.keys(desk.COMMAND_POLICY);
    assert.equal(all.length, 51);
    for (const command of all) assert.equal(desk.isWorkbenchCommand(command), true, command);
    assert.deepEqual(
      all.filter((c) => !covered.has(c)),
      [],
    );
    assert.deepEqual(
      all.filter((c) => !succeededCommands.has(c)),
      [],
      "all 51 workbench commands must succeed at least once",
    );
    assert.ok(erroredCommands.size >= 10, "error paths should also be exercised");
    await expectCode(run(ctx, "fanqie.chapter.delete", {}), "input.invalid");
    await expectCode(run(ctx, "fanqie.chapter.get", { work: "x" }), "input.invalid");
  });
});

test("V4.0 AppRuntime 端到端：2-Tier 模型路由、协作档位、内置技能加载与安全边界", async () => {
  await withTempDir("zz-runtime-v4-", async (base) => {
    const stateRoot = path.join(base, "state");
    const wsRoot = path.join(base, "ws");
    const runtime = await desk.createAppRuntime({
      stateRoot,
      initialWorkspaceRoot: wsRoot,
      backupScriptPath: path.join(ROOT, "scripts", "backup.mjs"),
      host: {
        kind: "electron",
        packaged: false,
        platform: process.platform,
        cipher: plainCipher,
        pickDirectory: async () => null,
        pickSave: async () => null,
        openTextFile: async () => null,
        copyText: () => {},
        openExternal: async () => {},
        openPath: async () => {},
        runBackup: async () => {},
      },
      builtinSkillsDir: (mode) => path.join(ROOT, "packages", mode, "skills"),
      emit: () => {},
    });
    const rpc = desk.createRpcHandlers(runtime.services);
    try {
      const stateRes = await rpc.invoke("app.state", []);
      assert.equal(stateRes.ok, true);
      assert.equal(stateRes.value.version, desk.APP_VERSION);

      // 保存 2-Tier 模型绑定（primary + fast）与心流协作档位
      const saveModels = await rpc.invoke("models.save", [
        {
          connections: [
            {
              id: "c-main",
              label: "主连接",
              provider: "openai",
              api: "openai-completions",
              baseUrl: "https://api.example.com/v1",
              keyless: false,
              apiKey: "sk-v4-test-key",
              contextWindow: 128_000,
              maxTokens: 4096,
            },
          ],
          roles: {
            primary: { connection: "c-main", model: "gpt-4.1", thinking: "low" },
          },
        },
      ]);
      assert.equal(saveModels.ok, true);
      // 未配置 fast 时自动回落 primary
      const resolvedFast = desk.bindingFor(saveModels.value.models.roles, "fast");
      assert.equal(resolvedFast?.model, "gpt-4.1");

      const saveCollab = await rpc.invoke("settings.save", [
        { engine: { ...desk.DEFAULT_SETTINGS.engine, collaborationMode: "flow" } },
      ]);
      assert.equal(saveCollab.ok, true);
      assert.equal(saveCollab.value.engine.collaborationMode, "flow");

      const skillsRes = await rpc.invoke("workbench.call", [
        { command: "skills.list", input: { mode: "fanqie" } },
      ]);
      assert.equal(skillsRes.ok, true);
      assert.ok(skillsRes.value.skills.length >= 8);

      const runningRes = await rpc.invoke("session.running", []);
      assert.equal(runningRes.ok, true);
      assert.deepEqual(runningRes.value, []);
    } finally {
      await runtime.dispose();
    }
  });
});
