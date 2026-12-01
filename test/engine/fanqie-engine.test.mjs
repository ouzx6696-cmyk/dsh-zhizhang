import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createFakeClock } from "../support/clock.mjs";
import { createFakeModelPort } from "../support/fake-port.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { sha256 } = await importTs("packages/core/src/fs/index.ts");
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { createModelGateway } = await importTs("packages/core/src/model/index.ts");
const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { emptyUsage, executePipeline } = await importTs("packages/core/src/pipeline/index.ts");
const { createBibleStore, traceEntityTimeline } = await importTs(
  "packages/fanqie/src/bible/index.ts",
);
const {
  bookPipeline,
  chapterPipeline,
  commands,
  dissectPipeline,
  fanqieModule,
  healthPipeline,
  ledgerPipeline,
  outlinePipeline,
  previewChapterContext,
  reviewPipeline,
  revisePipeline,
} = await importTs("packages/fanqie/src/index.ts");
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
  readChapter,
  readLibraryCards,
  readWorkPlan,
  saveChapter,
  saveLibraryCards,
  saveWorkPlan,
  updateWorkSettings,
} = commands;

function makeLongBody(seed, repeat = 60) {
  return Array.from(
    { length: repeat },
    (_, i) => `${seed}第${i + 1}段：林默稳住呼吸，目光紧盯着门外的身影。`,
  ).join("\n\n");
}

const FAKE_BEATS_JSON = JSON.stringify({
  scenes: [{ title: "主场景", goal: "推进冲突", conflict: "正面交锋", hook: "意外反转" }],
});

function makeGateway(port, clock) {
  return createModelGateway(
    port,
    {
      globalConcurrency: 4,
      perRunConcurrency: 4,
      roles: {
        writer: { connection: "c1", model: "m1" },
        reviewer: { connection: "c1", model: "m1" },
        editor: { connection: "c1", model: "m1" },
        judge: { connection: "c1", model: "m1" },
        planner: { connection: "c1", model: "m1" },
        archivist: { connection: "c1", model: "m1" },
      },
    },
    clock,
  );
}

function makeRunRecord(id, kind, target, request, nowIso) {
  return {
    format: FORMAT_VERSION,
    id,
    kind,
    target,
    request,
    state: "running",
    stateHistory: [{ to: "running", reason: "start", at: nowIso }],
    steps: [],
    usage: emptyUsage(),
    created: nowIso,
    updated: nowIso,
  };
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
        .tools("assistant", { mode: "fanqie", path: workPath })
        .find((t) => t.name === "fanqie_trace_entity")?.readonly,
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

test("bookPipeline isolates proposals, outlinePipeline validates actId and merges atomically, createChapterFromOutline guards conflicts", async () => {
  await withTempDir("zhizhang-book-outline-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    await fs.mkdir(path.join(dir, "plan"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "plan", "card.json"),
      JSON.stringify({ format: FORMAT_VERSION, title: "旧书名" }),
      "utf8",
    );

    const port = createFakeModelPort([
      {
        text: JSON.stringify({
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
        }),
      },
      {
        text: JSON.stringify({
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
        }),
      },
      {
        text: JSON.stringify({
          chapters: [
            {
              position: 1,
              title: "雨夜闻铃",
              synopsis: "引出古井异象",
              conflict: "来客夜访",
              hook: "铜铃自鸣",
            },
          ],
        }),
      },
    ]);
    const target = { mode: "fanqie", path: dir };
    const ctx = await bookPipeline.context(
      target,
      { title: "云海闻铃", genre: "悬疑", premise: "民俗悬疑", outlineCount: 1 },
      { clock, lock },
    );
    const res = await executePipeline(
      bookPipeline,
      makeRunRecord(ctx.runId, bookPipeline.kind, target, ctx.request, clock.iso()),
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(res.state, "awaiting-author");
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8")).title,
      "旧书名",
    );
    await bookPipeline.apply(res, { adopt: true }, { ...ctx, state: {} });
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8")).title,
      "云海闻铃",
    );

    // outlinePipeline rejects missing actId during prepare
    const badOutlineCtx = await outlinePipeline.context(
      target,
      { volume: 1, actId: "missing-act", startChapter: 6, count: 2 },
      { clock, lock },
    );
    await assert.rejects(
      () =>
        executePipeline(
          outlinePipeline,
          makeRunRecord(
            badOutlineCtx.runId,
            outlinePipeline.kind,
            target,
            badOutlineCtx.request,
            clock.iso(),
          ),
          badOutlineCtx,
          makeGateway(createFakeModelPort([]), clock),
          clock,
          new AbortController().signal,
        ),
      (err) => isAppError(err, "input.not_found"),
    );

    const outlinePort = createFakeModelPort([
      {
        text: JSON.stringify({
          chapters: [
            {
              position: 6,
              title: "夜探钟楼",
              synopsis: "潜入钟楼",
              conflict: "暗哨察觉",
              hook: "发现铜印",
            },
            {
              position: 7,
              title: "黎明搜捕",
              synopsis: "封城搜查",
              conflict: "城门封锁",
              hook: "递出通行符",
            },
          ],
        }),
      },
    ]);
    const oCtx = await outlinePipeline.context(
      target,
      { volume: 1, actId: "v1-a2", startChapter: 6, count: 2 },
      { clock, lock },
    );
    const oRes = await executePipeline(
      outlinePipeline,
      makeRunRecord(oCtx.runId, outlinePipeline.kind, target, oCtx.request, clock.iso()),
      oCtx,
      makeGateway(outlinePort, clock),
      clock,
      new AbortController().signal,
    );
    await outlinePipeline.apply(oRes, { adopt: true }, { ...oCtx, state: {} });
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

test("chapterPipeline (continue, multi-route, lineage), reviewPipeline, revisePipeline, healthPipeline, and ledgerPipeline", async () => {
  await withTempDir("zhizhang-ch-pipes-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-all");
    await createWork(workPath, { id: "book-all", title: "全流程测试", grade: "standard" }, lock);
    const target = { mode: "fanqie", path: workPath };
    const profileRoots = { builtinDir: path.join(process.cwd(), "packages/fanqie/profiles") };

    // 1. continueFromExisting guard & tampered-revise fallback
    await saveChapter(workPath, { chapterId: "C001", title: "空章", body: "   " }, lock);
    const failCtx = await chapterPipeline.context(
      target,
      { chapterId: "C001", continueFromExisting: true, grade: "economy" },
      { clock, lock },
    );
    await assert.rejects(
      () =>
        executePipeline(
          chapterPipeline,
          makeRunRecord(failCtx.runId, chapterPipeline.kind, target, failCtx.request, clock.iso()),
          failCtx,
          makeGateway(createFakeModelPort([]), clock),
          clock,
          new AbortController().signal,
        ),
      (err) => isAppError(err, "input.invalid"),
    );

    const prefix = makeLongBody("已写好的上半章前缀", 30);
    await saveChapter(workPath, { chapterId: "C001", title: "半章开篇", body: prefix }, lock);
    const tail = makeLongBody("无缝续写的下半章反转", 35);
    const guardPort = createFakeModelPort([
      { text: FAKE_BEATS_JSON },
      { text: `# 半章开篇\n\n${tail}\n<<<END>>>` },
      {
        text: JSON.stringify({
          verdict: "revise",
          issues: [{ kind: "reader", quote: "反转", issue: "偏慢", fix: "提速" }],
          summary: "修订",
        }),
      },
      { text: `# 半章开篇\n\n${makeLongBody("篡改前缀", 65)}\n<<<END>>>` },
    ]);
    const guardCtx = await chapterPipeline.context(
      target,
      { chapterId: "C001", continueFromExisting: true, grade: "economy" },
      { clock, lock },
    );
    await executePipeline(
      chapterPipeline,
      makeRunRecord(guardCtx.runId, chapterPipeline.kind, target, guardCtx.request, clock.iso()),
      guardCtx,
      makeGateway(guardPort, clock),
      clock,
      new AbortController().signal,
    );
    const guardCand = await fs.readFile(
      path.join(workPath, "candidates", "C001", `${guardCtx.runId}.md`),
      "utf8",
    );
    assert.ok(guardCand.includes("已写好的上半章前缀") && !guardCand.includes("篡改前缀"));

    // 2. golden multi-route with agreedBeats
    clock.advance(1000);
    const routesPort = createFakeModelPort([
      { text: `# 第二章 A\n\n${makeLongBody("快爽路线", 60)}\n<<<END>>>` },
      { text: `# 第二章 B\n\n${makeLongBody("悬念路线", 60)}\n<<<END>>>` },
      { text: JSON.stringify({ bestIndex: 1, summaries: ["节奏猛", "钩子强"], reason: "B更佳" }) },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) },
    ]);
    const rCtx = await chapterPipeline.context(
      target,
      {
        chapterId: "C002",
        grade: "standard",
        golden: "true",
        brief: { goal: "反制", agreedBeats: ["逼宫", "亮牌"] },
      },
      { clock, lock },
    );
    const rDone = await executePipeline(
      chapterPipeline,
      makeRunRecord(rCtx.runId, chapterPipeline.kind, target, rCtx.request, clock.iso()),
      rCtx,
      makeGateway(routesPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.ok(
      rDone.steps.some((s) => s.id === "beats-from-brief") &&
        !rDone.steps.some((s) => s.id === "beats"),
    );
    assert.equal((await listCandidates(workPath, "C002")).length, 2);

    // 3. deai + reject finalize guard
    clock.advance(1000);
    const deaiPort = createFakeModelPort([
      { text: `# 半章开篇\n\n${makeLongBody("去腔改写", 60)}\n<<<END>>>` },
    ]);
    const dCtx = await revisePipeline.context(
      target,
      { chapterId: "C001", mode: "deai" },
      { clock, lock },
    );
    await executePipeline(
      revisePipeline,
      makeRunRecord(dCtx.runId, revisePipeline.kind, target, dCtx.request, clock.iso()),
      dCtx,
      makeGateway(deaiPort, clock),
      clock,
      new AbortController().signal,
    );
    await updateWorkSettings(workPath, { requireEditorPass: true }, lock);
    await acceptCandidate(workPath, { chapterId: "C001", candidateId: dCtx.runId }, lock);
    await assert.rejects(
      () => finalizeChapter(workPath, { chapterId: "C001" }, lock),
      (err) => isAppError(err, "gate.denied"),
    );

    // 4. revise mode requires issues or note
    const badReviseCtx = await revisePipeline.context(
      target,
      { chapterId: "C001", mode: "revise" },
      { clock, lock },
    );
    await assert.rejects(
      () =>
        executePipeline(
          revisePipeline,
          makeRunRecord(
            badReviseCtx.runId,
            revisePipeline.kind,
            target,
            badReviseCtx.request,
            clock.iso(),
          ),
          badReviseCtx,
          makeGateway(createFakeModelPort([]), clock),
          clock,
          new AbortController().signal,
        ),
      (err) => isAppError(err, "input.invalid"),
    );

    // 5. reviewPipeline + healthPipeline
    clock.advance(1000);
    const revPort = createFakeModelPort([
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) },
    ]);
    const revCtx = await reviewPipeline.context(
      target,
      { chapterId: "C001" },
      { clock, lock, profileId: "default", profileRoots },
    );
    const revDone = await executePipeline(
      reviewPipeline,
      makeRunRecord(revCtx.runId, reviewPipeline.kind, target, revCtx.request, clock.iso()),
      revCtx,
      makeGateway(revPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(revDone.state, "awaiting-author");

    clock.advance(1000);
    const healthPort = createFakeModelPort([
      {
        text: JSON.stringify({
          findings: [],
          summary: "稳步推进",
          recommendations: ["保持当前节奏"],
        }),
      },
    ]);
    const hCtx = await healthPipeline.context(
      target,
      {},
      { clock, lock, profileId: "default", profileRoots },
    );
    const hDone = await executePipeline(
      healthPipeline,
      makeRunRecord(hCtx.runId, healthPipeline.kind, target, {}, clock.iso()),
      hCtx,
      makeGateway(healthPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(hDone.state, "awaiting-author");

    // 6. ledgerPipeline real chapter position + seeded directory
    const ledgerPort = createFakeModelPort([
      {
        text: JSON.stringify({
          chapterSummary: "林默登上孤峰。",
          handoff: { ending: "对峙", positions: { 林默: "孤峰" }, hook: "剑吟", emotion: "肃杀" },
          deltas: [
            {
              quote: "林默稳住呼吸",
              kind: "state",
              targetId: "ent-lin",
              name: "林默",
              detail: "孤峰迎战",
              field: "位置",
              value: "孤峰",
            },
          ],
        }),
      },
    ]);
    await saveChapter(
      workPath,
      { chapterId: "C100", title: "第一百章 决战", body: "林默稳住呼吸，登上孤峰。" },
      lock,
    );
    const lCtx = await ledgerPipeline.context(target, { chapterId: "C100" }, { clock, lock });
    await executePipeline(
      ledgerPipeline,
      makeRunRecord(lCtx.runId, ledgerPipeline.kind, target, lCtx.request, clock.iso()),
      lCtx,
      makeGateway(ledgerPort, clock),
      clock,
      new AbortController().signal,
    );
    const bAfter = await createBibleStore(lock, clock).read(workPath);
    assert.equal(bAfter.pending.find((p) => p.op.type === "state.add")?.op.entry.since, 100);
  });
});

test("lineage derivedFrom tracking and tripartite bible settlement work end-to-end", async () => {
  await withTempDir("zhizhang-lineage-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-lineage");
    await createWork(workPath, { id: "book-lineage", title: "谱系与沉淀", grade: "economy" }, lock);
    const target = { mode: "fanqie", path: workPath };

    await saveChapter(workPath, { chapterId: "C001", title: "第一章", body: "正式初稿" }, lock);
    const bodyA = makeLongBody("分支A剧情", 60);
    const bodyB = makeLongBody("分支B暗号", 60);
    const candDir = path.join(workPath, "candidates", "C001");
    await fs.mkdir(candDir, { recursive: true });
    await fs.writeFile(path.join(candDir, "cand-A.md"), `# 第一章A\n\n${bodyA}`, "utf8");
    await fs.writeFile(path.join(candDir, "cand-B.md"), `# 第一章B\n\n${bodyB}`, "utf8");

    const port = createFakeModelPort([
      { text: FAKE_BEATS_JSON },
      { text: `# 第二章\n\n${makeLongBody("承接B", 60)}\n<<<END>>>` },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) },
    ]);
    const ctx = await chapterPipeline.context(
      target,
      { chapterId: "C002", previousCandidateId: "cand-B", grade: "economy" },
      { clock, lock },
    );
    await executePipeline(
      chapterPipeline,
      makeRunRecord(ctx.runId, chapterPipeline.kind, target, ctx.request, clock.iso()),
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );

    const c2 = await listCandidates(workPath, "C002");
    assert.equal(c2[0].derivedFrom?.sourceHash, sha256(bodyB));
    assert.equal(
      (await acceptCandidate(workPath, { chapterId: "C001", candidateId: "cand-A" }, lock))
        .staleDownstreamCandidates.length,
      1,
    );
    assert.equal(
      (await acceptCandidate(workPath, { chapterId: "C001", candidateId: "cand-B" }, lock))
        .staleDownstreamCandidates.length,
      0,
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

test("导出预检/中文题号、内置技法库保护与注入、安全合章与健康接缝体检", async () => {
  await withTempDir("zhizhang-v2-opt-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "work");
    const libraryRoot = path.join(root, "lib");
    const profileRoots = {
      builtinDir: path.join(process.cwd(), "packages/fanqie/profiles"),
      userDir: path.join(root, "profiles"),
    };
    await createWork(
      workPath,
      { id: "w1", title: "测试书", grade: "economy", scale: "short" },
      lock,
    );
    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };

    // 1. 内置技法库只读暴露 + 写入/拆解拦截 + 绑定入上下文
    const sources = await listLibrarySources(libraryRoot);
    assert.equal(sources[0].builtin, true);
    assert.equal(sources[0].id, "builtin-fanqie-techniques");
    const { cards, report } = await readLibraryCards(libraryRoot, sources[0].id);
    assert.ok(cards.length >= 60 && report.includes("按创作症状快速定位"));
    await assert.rejects(saveLibraryCards(libraryRoot, sources[0].id, cards, lock), (err) =>
      isAppError(err, "gate.denied"),
    );
    const dissectCtx = await dissectPipeline.context(
      { mode: "fanqie", path: libraryRoot },
      { sourceId: sources[0].id, title: "禁止覆盖" },
      { clock, lock, profileId: "default", profileRoots },
    );
    await assert.rejects(
      executePipeline(
        dissectPipeline,
        makeRunRecord(
          dissectCtx.runId,
          dissectPipeline.kind,
          { mode: "fanqie", path: libraryRoot },
          dissectCtx.request,
          clock.iso(),
        ),
        dissectCtx,
        makeGateway(createFakeModelPort([]), clock),
        clock,
        new AbortController().signal,
      ),
      (err) => isAppError(err, "gate.denied"),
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

    // 4. healthPipeline 机械扫描与跨章接缝抽样
    let seenHealthPrompt = "";
    const healthPort = createFakeModelPort((req) => {
      seenHealthPrompt = req.user;
      return {
        text: JSON.stringify({
          findings: [],
          summary: "接缝与指标已核",
          recommendations: ["保留前段对话密度"],
        }),
      };
    });
    const hCtx = await healthPipeline.context(
      { mode: "fanqie", path: workPath },
      { upToChapter: 3 },
      { clock, lock, profileId: "default", profileRoots },
    );
    const hDone = await executePipeline(
      healthPipeline,
      makeRunRecord(
        hCtx.runId,
        healthPipeline.kind,
        { mode: "fanqie", path: workPath },
        { upToChapter: 3 },
        clock.iso(),
      ),
      hCtx,
      makeGateway(healthPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(hDone.state, "awaiting-author");
    const healthReport = JSON.parse(
      await fs.readFile(path.join(workPath, "plan", "health", "up-to-3.json"), "utf8"),
    );
    assert.equal(healthReport.mechanicalSummary.scannedCount, 3);
    assert.equal(healthReport.mechanicalSummary.seamSampleCount, 2);
    assert.ok(seenHealthPrompt.includes("seamSamples"));
    assert.ok(seenHealthPrompt.includes("ch-001") && seenHealthPrompt.includes("ch-002"));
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
        format: "zhizhang/3.0",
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
