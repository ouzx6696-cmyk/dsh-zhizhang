import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { sha256 } = await importTs("packages/core/src/fs/index.ts");
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { createBibleStore, traceEntityTimeline } = await importTs(
  "packages/fanqie/src/bible/index.ts",
);
const { commands, fanqieModule, previewChapterContext } = await importTs(
  "packages/fanqie/src/index.ts",
);
const {
  acceptCandidate,
  bindReferenceCards,
  createChapterFromOutline,
  createWork,
  exportWorkTxt,
  finalizeChapter,
  importLegacyWork,
  listCandidates,
  listChapters,
  listLibrarySources,
  mergeChapters,
  preflightBookExport,
  previewLegacyWork,
  promotePlanProposal,
  readChapter,
  readLibraryCards,
  readWorkPlan,
  saveChapter,
  saveLibraryCards,
  saveWorkPlan,
  stageCandidateDraft,
  stagePlanProposal,
  updateWorkSettings,
} = commands;

function makeLongBody(seed, repeat = 60) {
  return Array.from(
    { length: repeat },
    (_, i) => `${seed}第${i + 1}段：林默稳住呼吸，目光紧盯着门外的身影。`,
  ).join("\n\n");
}

test("bible store propose/decide, asOf windowing, paid threads, and future ledger filtering", async () => {
  await withTempDir("zhizhang-bible-", async (workDir) => {
    const clock = createFakeClock();
    const store = createBibleStore(createLockService(clock));
    const prov = { source: "author", at: clock.iso() };
    const pending = await store.propose(
      workDir,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-lin",
            kind: "character",
            name: "林默",
            aliases: ["默哥", "林师兄"],
            summary: "主角",
            locked: [],
            provenance: prov,
          },
        },
        {
          type: "entity.upsert",
          entity: {
            id: "ent-rule",
            kind: "rule",
            name: "灵气枯竭",
            aliases: [],
            summary: "世界观铁律",
            locked: ["灵气枯竭"],
            global: true,
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-1",
            entity: "ent-lin",
            field: "境界",
            value: "炼气三层",
            since: 1,
            until: 5,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-2",
            entity: "ent-lin",
            field: "境界",
            value: "筑基初期",
            since: 5,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-due",
            title: "玉佩秘纹",
            kind: "foreshadow",
            opened: 1,
            plannedPayoff: 10,
            beats: [{ chapter: 1, kind: "plant", note: "初次发光" }],
            status: "open",
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-forgot",
            title: "黑衣人令牌",
            kind: "mystery",
            opened: 2,
            beats: [{ chapter: 2, kind: "plant", note: "留下令牌" }],
            status: "open",
          },
        },
      ],
      prov,
    );
    for (const item of pending) await store.decide(workDir, item.id, "accept");

    const bible = await store.read(workDir);
    assert.deepEqual(
      store.asOf(bible, 3).states.map((s) => s.value),
      ["炼气三层"],
    );
    const viewCh5 = store.asOf(bible, 5);
    assert.deepEqual(
      viewCh5.states.map((s) => s.value),
      ["筑基初期"],
    );
    assert.equal(store.match(viewCh5, ["林师兄推门而入，默哥随后跟上。"])[0].count, 2);
    assert.deepEqual(
      store.audit(bible, 12).map((f) => `${f.kind}:${f.refId}`),
      ["due_unpaid:th-due", "forgotten_thread:th-forgot"],
    );
  });

  const store = createBibleStore(createLockService(createFakeClock()));
  const prov = { source: "author", at: "2026-01-01T00:00:00.000Z" };
  const bible = {
    entities: [
      {
        id: "ent-author",
        kind: "character",
        name: "初始角色",
        aliases: [],
        summary: "",
        locked: [],
        provenance: prov,
      },
      {
        id: "ent-future",
        kind: "character",
        name: "五十章反派",
        aliases: [],
        summary: "",
        locked: [],
        provenance: { source: "ledger", chapter: 50, at: prov.at },
      },
    ],
    states: [],
    threads: [
      {
        id: "th-long",
        title: "百年秘钥",
        kind: "foreshadow",
        opened: 100,
        beats: [
          { chapter: 100, kind: "plant", note: "埋下" },
          { chapter: 200, kind: "pay", note: "揭晓" },
        ],
        status: "paid",
      },
    ],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };
  assert.deepEqual(
    store.asOf(bible, 30).entities.map((e) => e.id),
    ["ent-author"],
  );
  assert.deepEqual(
    store.asOf(bible, 50).entities.map((e) => e.id),
    ["ent-author", "ent-future"],
  );
  assert.deepEqual(
    store.asOf(bible, 150).threads.map((t) => t.id),
    ["th-long"],
  );
  assert.deepEqual(store.asOf(bible, 200).threads, []);
});

test("traceEntityTimeline and importLegacyWork support aliases, body truncation, and lossless backup", async () => {
  await withTempDir("zhizhang-trace-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-trace");
    await createWork(workPath, { id: "book-trace", title: "回查测试" }, lock);
    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const pending = await store.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-shen",
            kind: "character",
            name: "沈青蝉",
            aliases: ["青蝉", "沈师姐"],
            summary: "剑阁首徒",
            locked: [],
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-1",
            entity: "ent-shen",
            field: "伤势",
            value: "左肩中寒毒",
            since: 2,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "knowledge.set",
          row: { id: "kn-1", holder: "沈师姐", fact: "知晓黑市密道入口", level: "知情", since: 3 },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-1",
            title: "寒毒解药",
            kind: "mystery",
            opened: 2,
            beats: [{ chapter: 4, kind: "push", note: "找到残方" }],
            status: "open",
          },
        },
        {
          type: "chapter.record",
          record: {
            chapter: "C001",
            position: 1,
            revision: "rev-001",
            summary: "沈青蝉雨夜救人",
            hook: "玉佩",
            emotion: "紧张",
            handoff: {
              ending: "离开",
              openQuestions: [],
              positions: { 沈青蝉: "城北" },
              carried: [],
            },
          },
        },
      ],
      prov,
    );
    for (const item of pending) await store.decide(workPath, item.id, "accept");

    await saveChapter(
      workPath,
      { chapterId: "C001", title: "初逢", body: "沈青蝉收剑入鞘，又听人喊了一声青蝉。" },
      lock,
    );
    await saveChapter(
      workPath,
      { chapterId: "C002", title: "寒毒", body: "沈师姐按住肩头伤处。" },
      lock,
    );

    const traced = await traceEntityTimeline(
      workPath,
      "青蝉",
      { includeBody: true, maxBodyHits: 2 },
      lock,
    );
    assert.equal(traced.matchedEntity?.id, "ent-shen");
    assert.equal(traced.events[0].source, "entity");
    assert.equal(traced.bodyHitsTruncated, true);
    assert.equal(
      fanqieModule
        .tools("lead", { mode: "fanqie", path: workPath })
        .find((t) => t.name === "bible_query")?.readonly,
      true,
    );

    await assert.rejects(
      () => traceEntityTimeline(root, "   "),
      (err) => isAppError(err, "input.invalid"),
    );
  });

  await withTempDir("zhizhang-import-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const worksRoot = path.join(root, "works");
    await fs.mkdir(worksRoot, { recursive: true });

    const txtPath = path.join(root, "old-book.txt");
    await fs.writeFile(
      txtPath,
      "楔子前情。\n\n第一章 废材退婚\n退婚书拍在案上。\n第2章 逆袭觉醒\n青光浮现。",
      "utf8",
    );
    const resTxt = await importLegacyWork(
      {
        worksRoot,
        workId: "legacy-txt",
        title: "旧书单文件",
        sourcePath: txtPath,
        sourceKind: "single_txt",
        allowedRoot: root,
      },
      lock,
      clock,
    );
    assert.equal(resTxt.chapterIds[0], "C000");
    assert.equal((await listChapters(resTxt.workPath))[0].status, "final");
    assert.ok((await readChapter(resTxt.workPath, "C001")).body.includes("退婚书拍在案上"));

    const folderPath = path.join(root, "chapters-folder");
    await fs.mkdir(folderPath, { recursive: true });
    await fs.writeFile(path.join(folderPath, "第10章 终局.md"), "# 终局之战\n\n尘埃落定。", "utf8");
    await fs.writeFile(path.join(folderPath, "第2章 启程.txt"), "背起行囊走出山村。", "utf8");
    await fs.writeFile(
      path.join(folderPath, "第1章 初醒.md"),
      "# 初醒\n\n推开木窗见晨光。",
      "utf8",
    );
    const resFolder = await importLegacyWork(
      {
        worksRoot,
        workId: "legacy-folder",
        title: "旧书目录",
        sourcePath: folderPath,
        sourceKind: "folder",
        allowedRoot: root,
        chapterStatus: "drafted",
      },
      lock,
      clock,
    );
    assert.deepEqual(
      (await listChapters(resFolder.workPath)).map((c) => c.title),
      ["初醒", "第2章 启程", "终局之战"],
    );

    const gbkPath = path.join(root, "gbk-book.txt");
    const gbkRaw = Buffer.from([
      0xb5, 0xda, 0x31, 0xd5, 0xc2, 0x20, 0xbf, 0xaa, 0xc6, 0xaa, 0x0a, 0xd5, 0xfd, 0xce, 0xc4,
      0xc4, 0xda, 0xc8, 0xdd, 0xa1, 0xa3,
    ]);
    await fs.writeFile(gbkPath, gbkRaw);
    const preview = await previewLegacyWork({
      sourcePath: gbkPath,
      sourceKind: "single_txt",
      allowedRoot: root,
    });
    assert.equal(preview.encoding, "gb18030");
    const resGbk = await importLegacyWork(
      {
        worksRoot,
        workId: "legacy-gbk",
        title: "旧书GBK",
        sourcePath: gbkPath,
        sourceKind: "single_txt",
        allowedRoot: root,
        chapterStatus: "drafted",
      },
      lock,
      clock,
    );
    assert.equal(
      Buffer.compare(await fs.readFile(path.join(resGbk.backupDir, "gbk-book.txt")), gbkRaw),
      0,
    );
  });
});

test("V4.0 stagePlanProposal/promotePlanProposal 原子晋升与 createChapterFromOutline 冲突保护", async () => {
  await withTempDir("zhizhang-book-outline-", async (root) => {
    const dir = path.join(root, "book-plan");
    const clock = createFakeClock();
    const lock = createLockService(clock);
    await createWork(dir, { id: "w-plan", title: "旧书名", grade: "standard" }, lock, clock);
    await fs.mkdir(path.join(dir, "plan"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "plan", "card.json"),
      JSON.stringify({ format: FORMAT_VERSION, title: "旧书名" }),
      "utf8",
    );

    const staged = await stagePlanProposal(
      dir,
      {
        proposalId: "prop-plan-1",
        summary: "云海闻铃立项与首卷",
        card: {
          title: "云海闻铃",
          genre: "悬疑",
          pace: "slow",
          readerPromise: "揭开百年沉案",
          hook: "铜铃自鸣",
          sellingPoints: ["悬疑"],
          targetAudience: "悬疑读者",
        },
        foundation: {
          protagonist: { name: "沈砚", goal: "查明沉案", flaw: "谨慎", goldenFinger: "铜铃" },
          antagonist: { name: "周判官", motivation: "掩盖旧档", response: "封锁证人" },
          worldview: "雾气缭绕",
          powerSystem: "听铃",
          coreConflict: "旧案掩盖",
          locks: ["古铃一日三响"],
        },
        volumes: [
          {
            volume: 1,
            title: "雾起青崖",
            summary: "初遇异象",
            startChapter: 1,
            endChapter: 10,
            entryCondition: "验井",
            acts: [
              { id: "v1-a1", title: "第一幕", goal: "查封条", startChapter: 1, endChapter: 5 },
              { id: "v1-a2", title: "第二幕", goal: "夜探钟楼", startChapter: 6, endChapter: 10 },
            ],
          },
        ],
        outlines: [
          {
            position: 1,
            title: "雨夜闻铃",
            synopsis: "引出古井异象",
            conflict: "来客夜访",
            hook: "铜铃自鸣",
          },
          {
            position: 6,
            volume: 1,
            actId: "v1-a2",
            title: "夜探钟楼",
            synopsis: "潜入钟楼",
            conflict: "暗哨察觉",
            hook: "发现铜印",
          },
          {
            position: 7,
            volume: 1,
            actId: "v1-a2",
            title: "黎明搜捕",
            synopsis: "封城搜查",
            conflict: "城门封锁",
            hook: "递出通行符",
          },
        ],
      },
      lock,
      clock,
    );
    // 暂存期间不污染正式 plan/card.json
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8")).title,
      "旧书名",
    );
    await promotePlanProposal(dir, staged.proposalId, lock, clock);
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8")).title,
      "云海闻铃",
    );
    assert.equal((await readWorkPlan(dir)).outlines.length, 3);

    const created = await createChapterFromOutline(dir, { position: 6 }, lock);
    assert.equal(created.meta.id, "ch-006");
    await assert.rejects(
      () => createChapterFromOutline(dir, { position: 6 }, lock),
      (err) => isAppError(err, "storage.conflict"),
    );

    const preview = await previewChapterContext(dir, { chapterId: "ch-006" });
    assert.equal(preview.outlineSource, "book-outline");
    assert.equal(preview.nextChapterTitle, "第7章 黎明搜捕");
    assert.ok(preview.diagnostics.layers.some((l) => l.id === "l0-lookahead"));
  });
});

test("V4.0 沙箱候选稿谱系 derivedFrom、下游过期告警、定稿门禁与三态设定沉淀", async () => {
  await withTempDir("zhizhang-lineage-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-lineage");
    await createWork(workPath, { id: "book-lineage", title: "谱系与沉淀", grade: "economy" }, lock);

    const ch1 = await saveChapter(
      workPath,
      { chapterId: "C001", title: "第一章", body: "正式初稿" },
      lock,
    );
    const bodyA = makeLongBody("分支A剧情", 60);
    const bodyB = makeLongBody("分支B暗号", 60);
    const candA = await stageCandidateDraft(
      workPath,
      { chapterId: "C001", title: "第一章A", body: bodyA, routeIndex: 0, routeLabel: "路线A" },
      lock,
      clock,
    );
    const candB = await stageCandidateDraft(
      workPath,
      { chapterId: "C001", title: "第一章B", body: bodyB, routeIndex: 1, routeLabel: "路线B" },
      lock,
      clock,
    );
    const cand2 = await stageCandidateDraft(
      workPath,
      {
        chapterId: "C002",
        title: "第二章",
        body: makeLongBody("承接B", 60),
        derivedFrom: {
          kind: "candidate",
          chapterId: "C001",
          candidateId: candB.candidateId,
          sourceHash: sha256(bodyB),
        },
      },
      lock,
      clock,
    );
    assert.ok(cand2.candidateId);

    const c2 = await listCandidates(workPath, "C002");
    assert.equal(c2[0].derivedFrom?.sourceHash, sha256(bodyB));
    const accA = await acceptCandidate(
      workPath,
      { chapterId: "C001", candidateId: candA.candidateId, expectedRevision: ch1.meta.revision },
      lock,
    );
    assert.equal(accA.staleDownstreamCandidates.length, 1);
    const accB = await acceptCandidate(
      workPath,
      { chapterId: "C001", candidateId: candB.candidateId, expectedRevision: accA.meta.revision },
      lock,
    );
    assert.equal(accB.staleDownstreamCandidates.length, 0);

    // requireEditorPass 开启时，drafted 章节不可直接定稿
    await updateWorkSettings(workPath, { requireEditorPass: true }, lock);
    await assert.rejects(
      () =>
        finalizeChapter(
          workPath,
          { chapterId: "C001", expectedRevision: accB.meta.revision },
          lock,
        ),
      (err) => isAppError(err, "gate.denied"),
    );

    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const seed = await store.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-hero",
            kind: "character",
            name: "顾渊",
            aliases: ["阿渊"],
            summary: "初出",
            locked: ["左耳缺口"],
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-old",
            entity: "ent-hero",
            field: "困境",
            value: "地牢",
            since: 1,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
      ],
      prov,
    );
    for (const i of seed) await store.decide(workPath, i.id, "accept");

    const tri = await store.propose(
      workPath,
      [
        {
          type: "state.add",
          entry: {
            id: "st-res",
            entity: "ent-hero",
            field: "困境",
            value: "越狱",
            since: 3,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-lt",
            entity: "ent-hero",
            field: "境界",
            value: "金丹",
            since: 3,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
        {
          type: "entity.upsert",
          entity: {
            id: "ent-hero",
            kind: "character",
            name: "顾渊",
            aliases: ["顾剑首"],
            summary: "执青冥剑",
            locked: ["青冥剑主"],
            provenance: prov,
          },
        },
      ],
      prov,
      [
        { settlement: "resolve_short_term" },
        { settlement: "settle_long_term" },
        { settlement: "update_profile" },
      ],
    );
    for (const i of tri) await store.decide(workPath, i.id, "accept");

    const bFinal = await store.read(workPath);
    assert.equal(bFinal.states.find((s) => s.id === "st-old")?.until, 3);
    assert.equal(bFinal.states.find((s) => s.id === "st-lt")?.status, "confirmed");
    assert.deepEqual(bFinal.entities.find((e) => e.id === "ent-hero")?.aliases, ["阿渊", "顾剑首"]);
  });
});

test("导出预检/中文题号、内置技法库保护与注入、安全合章", async () => {
  await withTempDir("zhizhang-v2-opt-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "work");
    const libraryRoot = path.join(root, "lib");
    await createWork(
      workPath,
      { id: "w1", title: "测试书", grade: "economy", scale: "short" },
      lock,
    );
    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };

    // 1. 内置技法库只读暴露 + 写入拦截 + 绑定入上下文
    const sources = await listLibrarySources(libraryRoot);
    assert.equal(sources[0].builtin, true);
    assert.equal(sources[0].id, "builtin-fanqie-techniques");
    const { cards, report } = await readLibraryCards(libraryRoot, sources[0].id);
    assert.ok(cards.length >= 60 && report.includes("按创作症状快速定位"));
    await assert.rejects(saveLibraryCards(libraryRoot, sources[0].id, cards, lock), (err) =>
      isAppError(err, "gate.denied"),
    );

    await bindReferenceCards(
      workPath,
      libraryRoot,
      { sourceId: sources[0].id, cardIds: ["tech-open-01"], scope: "work" },
      clock.iso(),
      lock,
    );
    await saveChapter(workPath, { chapterId: "ch-001", title: "开场", body: "一\n\n二" }, lock);
    const ctxPreview = await previewChapterContext(
      workPath,
      { chapterId: "ch-001" },
      { libraryRoot, lock },
    );
    assert.ok(ctxPreview.diagnostics.appliedCardIds.includes("tech-open-01"));

    // 2. 导出预检 + 严格模式阻塞 + 预览放行 + 中文数字章题
    await saveChapter(
      workPath,
      {
        chapterId: "ch-001",
        title: "雨夜开场",
        body: "“开门！”<!-- TODO -->\n**加粗词** 推门而出。",
      },
      lock,
    );
    await saveChapter(
      workPath,
      { chapterId: "ch-003", title: "第三日", body: "第三章正文无残留。" },
      lock,
    );
    const preflight = await preflightBookExport(workPath, { onlyFinal: false });
    assert.equal(preflight.ok, false);
    assert.deepEqual(preflight.missingPositions, [2]);
    assert.deepEqual(preflight.residueChapterIds, ["ch-001"]);
    await assert.rejects(exportWorkTxt(workPath, { onlyFinal: false, strict: true }), (err) =>
      isAppError(err, "gate.denied"),
    );
    const previewTxt = await exportWorkTxt(workPath, {
      onlyFinal: false,
      strict: true,
      preview: true,
      numberFormat: "chinese",
    });
    assert.ok(previewTxt.content.includes("第一章 雨夜开场"));
    assert.ok(previewTxt.content.includes("第三章 第三日"));

    // 3. 安全合章：拦截已发布章 + 合并未发布章并重排 + 同步 plan 与 bible + 扫描 overflowRefs
    await saveChapter(
      workPath,
      { chapterId: "ch-001", title: "第一章", body: "“林川！”第一段结束。" },
      lock,
    );
    await saveChapter(
      workPath,
      { chapterId: "ch-002", title: "第二章", body: "紧接前文第二段内容。" },
      lock,
    );
    await saveChapter(
      workPath,
      { chapterId: "ch-003", title: "第三章", body: "第三章独立新内容。" },
      lock,
    );
    await saveChapter(
      workPath,
      { chapterId: "ch-004", title: "第四章", body: "第四章结尾转折！" },
      lock,
    );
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
          synopsis: `第${p}章梗概`,
          conflict: "冲突",
          hook: "钩子",
        })),
      },
      lock,
      clock,
    );
    const pending = await store.propose(
      workPath,
      [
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
    for (const item of pending) await store.decide(workPath, item.id, "accept");

    await updateWorkSettings(workPath, { publishedThrough: "ch-001" }, lock);
    await assert.rejects(
      mergeChapters(workPath, { chapterIds: ["ch-001", "ch-002"] }, lock, clock),
      (err) => isAppError(err, "gate.denied"),
    );

    const mergeRes = await mergeChapters(
      workPath,
      { chapterIds: ["ch-002", "ch-003"], title: "二三合章", renumberSubsequent: true },
      lock,
      clock,
    );
    assert.equal(mergeRes.keptChapterId, "ch-002");
    assert.deepEqual(mergeRes.removedChapterIds, ["ch-003"]);
    assert.equal(mergeRes.renumbered.length, 1);
    assert.deepEqual(mergeRes.renumbered[0], {
      from: "ch-004",
      to: "ch-003",
      fromPosition: 4,
      toPosition: 3,
    });
    assert.ok(mergeRes.overflowRefs.includes("第4章"));
    const mergedList = await listChapters(workPath);
    assert.deepEqual(
      mergedList.map((r) => r.id),
      ["ch-001", "ch-002", "ch-003"],
    );
    const mergedDoc2 = await readChapter(workPath, "ch-002");
    assert.equal(mergedDoc2.meta.status, "drafted");
    assert.ok(
      mergedDoc2.body.includes("紧接前文第二段内容") &&
        mergedDoc2.body.includes("第三章独立新内容"),
    );
    const syncedPlan = await readWorkPlan(workPath);
    assert.equal(syncedPlan.volumes[0].endChapter, 3);
    assert.deepEqual(
      syncedPlan.outlines.map((o) => o.position),
      [1, 2, 3],
    );
    const syncedBible = await store.read(workPath);
    assert.equal(syncedBible.threads[0].plannedPayoff, 3);
    assert.equal(syncedBible.threads[0].beats[0].chapter, 3);
  });
});

test("exportWorkTxt 保留楔子与剔除围栏、preflight 拦重号、mergeChapters 拦序章与坏 JSON", async () => {
  await withTempDir("zhizhang-fq-reg-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(dir, "work-reg");
    await createWork(workPath, { id: "w-reg", title: "测试书", grade: "standard" }, lock, clock);
    await saveChapter(workPath, { chapterId: "ch-000", title: "楔子", body: "楔子正文" }, lock);
    await saveChapter(
      workPath,
      {
        chapterId: "ch-001",
        title: "第1章 破局",
        body: '正文开始。\n```json\n{"debug":true}\n```\n~~~\ntilde\n~~~\n正文结束。',
      },
      lock,
    );

    const exported = await exportWorkTxt(workPath, { onlyFinal: false, numberFormat: "arabic" });
    assert.match(exported.content, /楔子\r?\n\r?\n楔子正文/);
    assert.match(exported.content, /第1章 破局/);
    assert.ok(!exported.content.includes("debug"));
    assert.ok(!exported.content.includes("tilde"));

    await assert.rejects(
      commands.exportWorkDocx(workPath, { outPath: path.join(dir, "out.docx") }),
      (err) => isAppError(err, "input.invalid"),
    );

    // 重复 position 检测
    await saveChapter(workPath, { chapterId: "ch-001b", title: "重复章", body: "内容" }, lock);
    const preflight = await preflightBookExport(workPath, { onlyFinal: false });
    assert.equal(preflight.ok, false);
    assert.ok(preflight.issues.some((i) => i.code === "duplicate_position"));
    await fs.rm(path.join(workPath, "chapters", "ch-001b.md"), { force: true });

    // mergeChapters 拦截 position <= 0 与损坏 structure.json
    await assert.rejects(
      mergeChapters(workPath, { chapterIds: ["ch-000", "ch-001"] }, lock, clock),
      (err) => isAppError(err, "input.invalid"),
    );
    await fs.mkdir(path.join(workPath, "plan"), { recursive: true });
    await fs.writeFile(path.join(workPath, "plan", "structure.json"), "{broken", "utf8");
    await saveChapter(workPath, { chapterId: "ch-002", title: "二", body: "二章" }, lock);
    await assert.rejects(
      mergeChapters(workPath, { chapterIds: ["ch-001", "ch-002"] }, lock, clock),
      (err) => isAppError(err, "storage.format_unsupported"),
    );
  });
});

test("BibleStore 跨实例共享缓存、decideMany 单事务批采纳且 mergeChapters 同步重映射 references 与 candidates", async () => {
  await withTempDir("zz-bible-merge-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const lock = createLockService(clock);
    const workPath = path.join(dir, "work-bible");
    await createWork(workPath, { id: "w-bm", title: "设定重排", grade: "economy" }, lock, clock);
    await saveChapter(workPath, { chapterId: "ch-001", title: "一", body: "一" }, lock);
    await saveChapter(workPath, { chapterId: "ch-002", title: "二", body: "二" }, lock);
    await saveChapter(workPath, { chapterId: "ch-003", title: "三", body: "三" }, lock);

    const storeA = createBibleStore(lock, clock);
    const storeB = createBibleStore(lock, clock);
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
            provenance: { source: "author", at: clock.iso() },
          },
        },
        {
          type: "state.add",
          entry: {
            id: "s-realm",
            entity: "e-hero",
            field: "境界",
            value: "筑基",
            mode: "replace",
            since: 1,
            status: "confirmed",
            provenance: { source: "author", at: clock.iso() },
          },
        },
      ],
      { source: "author", at: clock.iso() },
    );
    await storeB.decideMany(
      workPath,
      pending.map((p) => p.id),
      "accept",
    );
    const afterA = await storeA.read(workPath);
    assert.equal(afterA.pending.length, 0);
    assert.equal(afterA.entities.length, 1);
    assert.equal(afterA.states.length, 1);
    await assert.rejects(() => fs.stat(path.join(workPath, "bible", "index.json")));

    // references.json + candidates/ 随合章重排迁移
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
            chapterId: "ch-003",
            boundAt: clock.iso(),
          },
        ],
      }),
      "utf8",
    );
    await fs.mkdir(path.join(workPath, "candidates", "ch-003"), { recursive: true });
    await fs.writeFile(
      path.join(workPath, "candidates", "ch-003", "cand-1.md"),
      "# 第3章候选\n\n候选正文",
      "utf8",
    );
    await mergeChapters(
      workPath,
      { chapterIds: ["ch-001", "ch-002"], renumberSubsequent: true },
      lock,
      clock,
    );
    const refs = await commands.readWorkReferenceBindings(workPath);
    assert.equal(refs[0].chapterId, "ch-002");
    assert.ok(await fs.stat(path.join(workPath, "candidates", "ch-002", "cand-1.md")));
  });
});

test("章节新建/空覆盖/大小写闸与 history 保留、设定集冲突拦截、版本基线必传与候选沙箱校验", async () => {
  await withTempDir("zhizhang-v421-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-v421");
    await createWork(workPath, { id: "book-v421", title: "数据安全回归", grade: "standard" }, lock);

    // 已有 3000 字 ch-012 不可被新建/大小写别名/空正文覆盖
    const originalBody = "雨夜古巷的石板路反着冷光，林川握紧断剑回头望去。".repeat(120);
    const saved = await saveChapter(
      workPath,
      { chapterId: "ch-012", title: "第十二章", body: originalBody, createOnly: true },
      lock,
    );
    await assert.rejects(
      () =>
        saveChapter(
          workPath,
          { chapterId: "ch-012", title: "恶意重写", body: "", createOnly: true },
          lock,
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    await assert.rejects(
      () =>
        saveChapter(
          workPath,
          { chapterId: "CH-012", title: "大小写别名", body: "", createOnly: true },
          lock,
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    await assert.rejects(
      () =>
        saveChapter(
          workPath,
          { chapterId: "ch-012", body: "", expectedRevision: saved.meta.revision },
          lock,
        ),
      (err) => isAppError(err, "input.invalid"),
    );
    const stillIntact = await commands.readChapter(workPath, "ch-012");
    assert.equal(stillIntact.body, originalBody);
    const chapterFiles = await fs.readdir(path.join(workPath, "chapters"));
    assert.deepEqual(chapterFiles, ["ch-012.md"]);

    // 显式 allowEmpty 允许清空并自动备份旧正文到 history/
    const cleared = await saveChapter(
      workPath,
      { chapterId: "ch-012", body: "", expectedRevision: saved.meta.revision, allowEmpty: true },
      lock,
    );
    assert.equal(cleared.body, "");
    const histAfterClear = await fs.readdir(path.join(workPath, "history"));
    assert.equal(histAfterClear.length, 1);

    // history/ 按每章上限（20）滚动裁剪
    let rev = cleared.meta.revision;
    for (let i = 1; i <= 23; i += 1) {
      const next = await saveChapter(
        workPath,
        { chapterId: "ch-012", body: `第 ${i} 版正文内容。`, expectedRevision: rev },
        lock,
      );
      rev = next.meta.revision;
    }
    const histPruned = (await fs.readdir(path.join(workPath, "history"))).filter((f) =>
      f.startsWith("ch-012-"),
    );
    assert.ok(histPruned.length <= 20, `expected <= 20 history files, got ${histPruned.length}`);

    // reviewChapter / finalizeChapter 缺少或过期 expectedRevision 被拒绝
    await assert.rejects(
      () => commands.reviewChapter(workPath, { chapterId: "ch-012", verdict: "pass" }, lock),
      (err) => isAppError(err, "input.invalid"),
    );
    await assert.rejects(
      () =>
        commands.reviewChapter(
          workPath,
          { chapterId: "ch-012", verdict: "pass", expectedRevision: "rev-stale" },
          lock,
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    const reviewed = await commands.reviewChapter(
      workPath,
      { chapterId: "ch-012", verdict: "pass", expectedRevision: rev },
      lock,
    );
    await assert.rejects(
      () => finalizeChapter(workPath, { chapterId: "ch-012" }, lock),
      (err) => isAppError(err, "input.invalid"),
    );
    await finalizeChapter(
      workPath,
      { chapterId: "ch-012", expectedRevision: reviewed.meta.revision },
      lock,
    );

    // stageCandidateDraft 拒绝路径穿越 candidateId
    await assert.rejects(
      () =>
        stageCandidateDraft(
          workPath,
          { chapterId: "ch-012", title: "穿越", body: "内容", candidateId: "../escape" },
          lock,
          clock,
        ),
      (err) => isAppError(err, "input.invalid") || isAppError(err, "security.path_outside"),
    );

    // publishedThrough 传入空字符串可清除
    await updateWorkSettings(workPath, { publishedThrough: "ch-010" }, lock);
    assert.equal((await commands.getWork(workPath)).publishedThrough, "ch-010");
    await updateWorkSettings(workPath, { publishedThrough: "" }, lock);
    assert.equal((await commands.getWork(workPath)).publishedThrough, undefined);

    // 正常跨章 replace 状态推进不误报冲突；真冲突（锁定/知情倒退/排队期间变更）在 decide/decideMany 中拦截
    const store = createBibleStore(lock, clock);
    const prov = { source: "ledger", at: clock.iso() };
    const seedItems = await store.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-mc",
            kind: "character",
            name: "陆沉",
            aliases: [],
            summary: "左臂残废",
            locked: ["左臂残废"],
            provenance: { source: "author", at: clock.iso() },
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-1",
            entity: "ent-mc",
            field: "境界",
            value: "炼气三层",
            since: 1,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "knowledge.set",
          row: {
            id: "k-1",
            holder: "ent-mc",
            fact: "玉佩来历",
            level: "知情",
            since: 2,
            provenance: prov,
          },
        },
      ],
      prov,
    );
    const seedRes = await store.decideMany(
      workPath,
      seedItems.map((i) => i.id),
      "accept",
    );
    assert.equal(seedRes.applied, 3);
    assert.equal(seedRes.skipped.length, 0);

    // 跨章正常推进（ch.1 -> ch.5）+ AI 增量 entity.upsert（不重传 locked）都不应误报冲突；同时混入 2 条真冲突
    const mixed = await store.propose(
      workPath,
      [
        {
          type: "state.add",
          entry: {
            id: "st-2",
            entity: "ent-mc",
            field: "境界",
            value: "筑基初期",
            since: 5,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "entity.upsert",
          entity: {
            id: "ent-mc",
            kind: "character",
            name: "陆沉",
            aliases: ["沉哥"],
            summary: "左臂残废，性格沉稳",
            locked: [],
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-bad-lock",
            entity: "ent-mc",
            field: "左臂",
            value: "完好无损",
            since: 6,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "knowledge.set",
          row: {
            id: "k-bad-downgrade",
            holder: "ent-mc",
            fact: "玉佩来历",
            level: "不知",
            since: 4,
            provenance: prov,
          },
        },
      ],
      prov,
    );
    assert.equal(mixed[0].conflictsWith, undefined);
    assert.equal(mixed[1].conflictsWith, undefined);
    assert.ok(mixed[2].conflictsWith?.startsWith("lock:"));
    assert.equal(mixed[3].conflictsWith, "k-1");

    // decideMany 自动放行前 2 条无冲突项，跳过后 2 条冲突项并留在 pending
    const mixedRes = await store.decideMany(
      workPath,
      mixed.map((i) => i.id),
      "accept",
    );
    assert.equal(mixedRes.applied, 2);
    assert.equal(mixedRes.skipped.length, 2);
    const afterMixed = await store.read(workPath);
    assert.equal(afterMixed.pending.length, 2);
    // 单条 decide 无 overrideConflict 时被拒绝
    await assert.rejects(
      () => store.decide(workPath, mixed[3].id, "accept"),
      (err) => isAppError(err, "storage.conflict"),
    );

    // 排队期间设定变更：先提 2 条同章同字段互斥状态，采纳第 1 条后，第 2 条重算冲突被拦截
    const raceItems = await store.propose(
      workPath,
      [
        {
          type: "state.add",
          entry: {
            id: "st-race-1",
            entity: "ent-mc",
            field: "位置",
            value: "青州城",
            since: 9,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-race-2",
            entity: "ent-mc",
            field: "位置",
            value: "京城",
            since: 9,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
      ],
      prov,
    );
    assert.equal(raceItems[0].conflictsWith, undefined);
    assert.equal(raceItems[1].conflictsWith, undefined);
    await store.decide(workPath, raceItems[0].id, "accept");
    await assert.rejects(
      () => store.decide(workPath, raceItems[1].id, "accept"),
      (err) => isAppError(err, "storage.conflict"),
    );
  });
});

test("合章后处理中断留下 pending.json，支持继续收尾与从备份完整回滚", async () => {
  await withTempDir("zhizhang-merge-recovery-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);

    // 场景 A：在 replace_bible 步骤注入失败 → listPendingMerges 检出 → resumePendingMerge 完成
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
    const pendingA = await commands.listPendingMerges(workA);
    assert.equal(pendingA.length, 1);
    assert.deepEqual(pendingA[0].remainingSteps, ["replace_bible"]);
    await commands.resumePendingMerge(workA, capturedBackup, lock, clock);
    assert.equal((await commands.listPendingMerges(workA)).length, 0);
    assert.deepEqual(
      (await commands.listChapters(workA)).map((c) => c.id),
      ["ch-001", "ch-002"],
    );

    // 场景 B：在 remove_obsolete 失败 → rollbackPendingMerge 完整恢复 3 章原貌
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
    await commands.rollbackPendingMerge(workB, rollbackBackup, lock);
    assert.equal((await commands.listPendingMerges(workB)).length, 0);
    const restored = await commands.listChapters(workB);
    assert.deepEqual(
      restored.map((c) => c.id),
      ["ch-001", "ch-002", "ch-003"],
    );
    assert.equal((await commands.readChapter(workB, "ch-001")).body, "原第一章。");
    assert.equal((await commands.readChapter(workB, "ch-003")).body, "原第三章。");

    // 场景 C：带候选稿且 renumberSubsequent=true 时在 remap_candidates 中断并重试，不能误删已迁移候选稿
    const workC = path.join(root, "book-cand-retry");
    await createWork(
      workC,
      { id: "book-cand-retry", title: "候选重排幂等", grade: "standard" },
      lock,
    );
    await saveChapter(workC, { chapterId: "ch-001", title: "一", body: "一" }, lock);
    await saveChapter(workC, { chapterId: "ch-002", title: "二", body: "二" }, lock);
    await saveChapter(workC, { chapterId: "ch-003", title: "三", body: "三" }, lock);
    await saveChapter(workC, { chapterId: "ch-004", title: "四", body: "四" }, lock);
    await commands.stageCandidateDraft(
      workC,
      { chapterId: "ch-003", candidateId: "cand-3", title: "三候选", body: "第三章候选正文" },
      lock,
      clock,
    );
    await commands.stageCandidateDraft(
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
    // 连续重试两次（模拟中间失败重入），ch-003->ch-002 与 ch-004->ch-003 候选稿必须完好无损
    await commands.resumePendingMerge(workC, candBackup, lock, clock);
    const ch2Cand = await fs.readFile(
      path.join(workC, "candidates", "ch-002", "cand-3.md"),
      "utf8",
    );
    const ch3Cand = await fs.readFile(
      path.join(workC, "candidates", "ch-003", "cand-4.md"),
      "utf8",
    );
    assert.match(ch2Cand, /第三章候选正文/);
    assert.match(ch3Cand, /第四章候选正文/);

    // 场景 D：主提交未落盘（commitDone=false 且章节未合并）时 resumePendingMerge 必拒，仅允许回滚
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
      () => commands.resumePendingMerge(workD, fakeBackup, lock, clock),
      (err) => isAppError(err, "storage.conflict"),
    );
    // ch-002 未被误删
    assert.equal((await commands.readChapter(workD, "ch-002")).body, "原二");

    // 场景 E：前缀碰撞（ch-1 与 ch-1-0）互不误删历史快照，领域层拒绝非法 publishedThrough
    await saveChapter(workD, { chapterId: "ch-1", title: "甲", body: "初版" }, lock);
    await saveChapter(workD, { chapterId: "ch-1-0", title: "甲零", body: "甲零初版" }, lock);
    const c10 = await commands.readChapter(workD, "ch-1-0");
    await saveChapter(
      workD,
      { chapterId: "ch-1-0", body: "甲零二版", expectedRevision: c10.meta.revision },
      lock,
    );
    for (let i = 0; i < 23; i += 1) {
      const c1 = await commands.readChapter(workD, "ch-1");
      await saveChapter(
        workD,
        { chapterId: "ch-1", body: `第${i}版`, expectedRevision: c1.meta.revision },
        lock,
      );
    }
    const histFiles = await fs.readdir(path.join(workD, "history"));
    assert.ok(
      histFiles.some((f) => /^ch-1-0-\d{15}-/.test(f)),
      "ch-1 的历史滚动清理绝不能误删 ch-1-0 的历史快照",
    );
    await assert.rejects(
      () => commands.updateWorkSettings(workD, { publishedThrough: "第 30 章!!" }, lock),
      (err) => isAppError(err, "input.invalid"),
    );
    // 历史快照列表与按名读取（严防跨章或非法文件名）
    const ch10Hist = await commands.listChapterHistory(workD, "ch-1-0");
    assert.equal(ch10Hist.length, 1);
    const ch10Snap = await commands.readChapterHistorySnapshot(
      workD,
      "ch-1-0",
      ch10Hist[0].fileName,
    );
    assert.equal(ch10Snap.body, "甲零初版");
    await assert.rejects(
      () => commands.readChapterHistorySnapshot(workD, "ch-1", ch10Hist[0].fileName),
      (err) => isAppError(err, "input.invalid"),
    );
  });
});
