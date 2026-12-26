import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import { readJson, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION, formatTag } from "@zhizhang/core/paths";
import {
  assembleChapterContext,
  resolveWorkPace,
  commands as fanqieCommands,
  previewChapterContext,
} from "@zhizhang/fanqie";
import {
  createBibleStore,
  hotStateAsOf,
  seamTimeJumpWarning,
  traceEntityTimeline,
} from "@zhizhang/fanqie/bible";
import { BIBLE_OP_TYPES } from "@zhizhang/fanqie/schemas";
import { loadEarlyChaptersForContext } from "../../../packages/fanqie/src/context/early-retrieval.js";
import { createLearningStore } from "../../../packages/fanqie/src/learning/store.js";
import { ArticleMetaSchema } from "../../../packages/toutiao/src/storage/articles.js";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";

test("写法逐维生效，首章免前文，临时技法不过章，缺章与候选风险可见", async () => {
  await withTempDir("zz-writing-", async (root) => {
    const work = path.join(root, "novel");
    await createWork(work, { id: "novel", title: "门外" });
    const build = (id, note) =>
      assembleChapterContext(work, { chapterId: id, note, budgetTokens: 800 });
    const text = ({ packet }) => [...packet.prefix, ...packet.suffix].map((b) => b.text).join("\n");
    const blank = await build("C001");
    assert.doesNotMatch(text(blank), /快爽|松弛白话/);
    assert.deepEqual(blank.diagnostics.warnings.continuity, []);
    await updateWorkSettings(work, {
      writing: {
        story: "悬疑揭秘",
        voice: "古意白描",
        pace: "layered",
        agreement: "礼俗让证人隐瞒身份",
      },
    });
    await updateWorkSettings(work, { writing: { pace: "slow" } });
    assert.equal(await resolveWorkPace(work), "slow");
    const first = await build("C001", "只在此处换视角");
    for (const phrase of [
      "悬疑揭秘",
      "古意白描",
      "慢燃",
      "礼俗让证人隐瞒身份",
      "只在此处换视角",
      "opening.md",
    ])
      assert.ok(text(first).includes(phrase));
    assert.doesNotMatch(text(first), /叠档|松弛白话/);
    await saveChapter(work, { chapterId: "C001", title: "旧门", body: "他把门闩拨开。" });
    const second = await build("C002");
    assert.match(text(second), /他把门闩拨开/);
    assert.doesNotMatch(text(second), /opening.md|只在此处换视角/);
    assert.match(second.diagnostics.warnings.continuity.join(""), /未定稿/);
    assert.match((await build("C003")).diagnostics.warnings.continuity.join(""), /缺第 2 章/);
    await updateWorkSettings(work, { writing: { voice: "" } });
    assert.doesNotMatch(text(await build("C002")), /古意白描/);

    await updateWorkSettings(work, {
      writing: {
        chapterLength: { min: 2000, max: 2600 },
        flavor: { gaze: "贴着卖伞人", warmth: "克制", hardBans: ["扫码"] },
      },
    });
    await updateWorkSettings(work, {
      writing: { flavor: { gaze: "改跟债主" }, chapterLength: null },
    });
    const persisted = JSON.parse(await fs.readFile(path.join(work, "work.json"), "utf8"));
    assert.ok(!("chapterLength" in persisted.writing));
    assert.deepEqual(persisted.writing.flavor, {
      gaze: "改跟债主",
      warmth: "克制",
      hardBans: ["扫码"],
    });
  });
});

test("已发旧书拒绝顺序改号，默认保留重号与原件", async () => {
  await withTempDir("zz-number-", async (root) => {
    const sourcePath = path.join(root, "old.txt");
    const original =
      "第1章 甲\n甲来了。\n第2章 乙\n乙来了。\n第2章 丙\n丙来了。\n第3章 丁\n丁来了。";
    await fs.writeFile(sourcePath, original);
    const input = {
      worksRoot: root,
      workId: "old",
      title: "旧稿",
      sourcePath,
      sourceKind: "single_txt",
      allowedRoot: root,
      publishedThrough: "C003",
    };
    await assert.rejects(
      () => importLegacyWork({ ...input, onDuplicate: "sequential" }),
      (e) => isAppError(e, "gate.denied"),
    );
    const result = await importLegacyWork(input);
    assert.deepEqual(result.chapterIds, ["C001", "C002", "C002b", "C003"]);
    assert.equal(await fs.readFile(sourcePath, "utf8"), original);
  });
});

const {
  acceptCandidate,
  bindReferenceCards,
  createChapterFromOutline,
  createWork,
  exportWorkDocx,
  exportWorkTxt,
  finalizeChapter,
  getWork,
  importLegacyWork,
  importLibrarySource,
  listCandidates,
  listChapters,
  listLibrarySources,
  preflightBookExport,
  previewLegacyWork,
  promotePlanProposal,
  readChapter,
  readLibraryCards,
  readWorkPlan,
  reviewChapter,
  saveChapter,
  saveLibraryCards,
  stageCandidateDraft,
  stagePlanProposal,
  updateWorkSettings,
} = fanqieCommands;

function makeLongBody(seed, repeat = 60) {
  return Array.from(
    { length: repeat },
    (_, i) => `${seed}第${i + 1}段：林默稳住呼吸，目光紧盯着门外的身影。`,
  ).join("\n\n");
}

test("formatTag 与 bible.json 严格执行 zhizhang/6.0，拒绝旧版格式且空目录零落盘", async () => {
  assert.equal(FORMAT_VERSION, "zhizhang/6.0");
  assert.equal(formatTag("zhizhang/6.0"), "zhizhang/6.0");
  assert.throws(
    () => formatTag("zhizhang/5.0"),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => formatTag("zhizhang/4.0"),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => formatTag("zhizhang/3.0"),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(
    () => formatTag("zhizhang/2.0"),
    (err) => isAppError(err, "input.invalid"),
  );

  await withTempDir("zz-v6-format-", async (dir) => {
    const metaFile = path.join(dir, "meta.json");
    await fs.writeFile(
      metaFile,
      JSON.stringify({
        format: "zhizhang/5.0",
        id: "a1",
        genre: "短图文",
        driver: "资讯型",
        status: "初稿待改",
        rulesVersion: "4.0.0",
        history: [],
      }),
    );
    await assert.rejects(
      () => readJson(metaFile, ArticleMetaSchema),
      (err) => isAppError(err, "storage.format_unsupported"),
    );

    const workDir = path.join(dir, "fresh-work");
    const store = createBibleStore();
    const empty = await store.read(workDir);
    assert.deepEqual(empty.entities, []);
    assert.deepEqual(empty.threads, []);
    assert.equal(
      await fs.access(path.join(workDir, "bible", "bible.json")).then(
        () => true,
        () => false,
      ),
      false,
    );
  });
});

test("BibleStore propose/decide/audit/hotState/voiceSamples 与时间片过滤", async () => {
  await withTempDir("zhizhang-bible-audit-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const pending = await store.propose(
      dir,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "e-1",
            kind: "character",
            name: "顾清",
            aliases: [],
            summary: "县衙主簿",
            locked: [],
            provenance: prov,
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-1",
            title: "密信去向",
            kind: "foreshadow",
            opened: 1,
            plannedPayoff: 5,
            beats: [{ chapter: 1, kind: "plant", note: "失踪的州府密信" }],
            status: "open",
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-2",
            title: "玉佩暗纹",
            kind: "mystery",
            opened: 1,
            beats: [{ chapter: 1, kind: "plant", note: "半块玉佩的来历" }],
            status: "open",
          },
        },
        {
          type: "knowledge.set",
          row: { id: "k-1", fact: "密信藏在城隍庙", holder: "e-1", level: "不知", since: 3 },
        },
        {
          type: "chapter.record",
          record: {
            chapter: "ch-012",
            position: 12,
            revision: "rev-12",
            summary: "顾清直接指出密信藏在城隍庙",
            handoff: { ending: "夜雨渐停", openQuestions: [], positions: {}, carried: [] },
            hook: "庙门微开",
            emotion: "紧张",
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-a",
            entity: "e-1",
            field: "伤势",
            value: "重伤昏迷",
            since: 8,
            until: 12,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-b",
            entity: "e-1",
            field: "伤势",
            value: "安然无恙",
            since: 8,
            mode: "replace",
            status: "confirmed",
            provenance: prov,
          },
        },
      ],
      prov,
    );
    for (const p of pending) await store.decide(dir, p.id, "accept", { overrideConflict: true });

    const firstRead = await store.read(dir);
    assert.deepEqual(await fs.readdir(path.join(dir, ".journal")), []);
    const kinds = new Set(store.audit(firstRead, 12).map((i) => i.kind));
    assert.ok(
      kinds.has("due_unpaid") &&
        kinds.has("forgotten_thread") &&
        kinds.has("knowledge_leak") &&
        kinds.has("state_conflict"),
    );

    // future ledger & asOf 窗口
    const futureBible = {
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
      store.asOf(futureBible, 30).entities.map((e) => e.id),
      ["ent-author"],
    );
    assert.deepEqual(
      store.asOf(futureBible, 50).entities.map((e) => e.id),
      ["ent-author", "ent-future"],
    );
    assert.deepEqual(
      store.asOf(futureBible, 150).threads.map((t) => t.id),
      ["th-long"],
    );
    assert.deepEqual(store.asOf(futureBible, 200).threads, []);

    // hot_state 与 voiceSamples 上限 4 条去重
    assert.equal(BIBLE_OP_TYPES.has("hot_state.set"), true);
    assert.equal(BIBLE_OP_TYPES.has("style.voice_sample"), true);
    const pendingHot = await store.propose(
      dir,
      [
        {
          type: "hot_state.set",
          hotState: {
            asOfChapter: 2,
            storyClock: "初秋寅时",
            timeJumpWarning: "距离上章已过七日，严禁写昨天",
            freezeFrame: "旧城码头茶棚",
            presentCast: ["沈砚"],
            awayCast: ["白羽"],
            resourceLedger: [{ name: "残玉", value: "半块" }],
            recentHookCadence: ["雨夜"],
            updatedAt: "2026-12-04T00:00:00Z",
          },
        },
        { type: "style.voice_sample", sample: "第一段风格样稿：雨夜茶棚冷清。" },
        { type: "style.voice_sample", sample: "第一段风格样稿：雨夜茶棚冷清。" },
        { type: "style.voice_sample", sample: "第二段风格样稿：灯火微暗摇曳。" },
        { type: "style.voice_sample", sample: "第三段风格样稿：码头潮声拍岸。" },
        { type: "style.voice_sample", sample: "第四段风格样稿：残玉泛出微光。" },
        { type: "style.voice_sample", sample: "第五段风格样稿：迷雾悄然散开。" },
      ],
      { source: "ledger", at: "2026-12-04T00:00:00Z" },
    );
    await store.decideMany(
      dir,
      pendingHot.map((p) => p.id),
      "accept",
    );
    const bibleHot = await store.read(dir);
    assert.equal(bibleHot.style.voiceSamples.length, 4);
    assert.equal(bibleHot.style.voiceSamples[0], "第五段风格样稿：迷雾悄然散开。");
    assert.equal(hotStateAsOf(bibleHot, 1), undefined);
    assert.equal(hotStateAsOf(bibleHot, 2)?.storyClock, "初秋寅时");
    assert.equal(seamTimeJumpWarning(bibleHot, 1), undefined);
    assert.ok(seamTimeJumpWarning(bibleHot, 2)?.includes("严禁写昨天"));
    await store.replace(dir, { ...bibleHot, hotState: undefined }, { reason: "clear-hot" });
    assert.equal((await store.read(dir)).hotState, undefined);
  });
});

test("traceEntityTimeline、importLegacyWork 与 L5 FTS5 早期章节检索", async () => {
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
    assert.equal(
      (
        await previewLegacyWork({
          sourcePath: gbkPath,
          sourceKind: "single_txt",
          allowedRoot: root,
        })
      ).encoding,
      "gb18030",
    );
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

  // L5 早期章节 FTS5 检索兼容自定义编号
  await withTempDir("zz-l5-custom-", async (tmp) => {
    const workPath = path.join(tmp, "自定义编号");
    await createWork(workPath, { id: "w-c", title: "自定义编号", grade: "standard" });
    await saveChapter(workPath, {
      chapterId: "arc1-intro",
      title: "序幕 青铜令现世",
      body: "沈砚在旧码头捡起那枚刻着青铜令暗纹的铜牌，风灯骤灭。",
    });
    for (let i = 2; i <= 12; i += 1) {
      await saveChapter(workPath, {
        chapterId: `arc1-ch-${String(i).padStart(2, "0")}`,
        title: `第${i}章`,
        body: `第${i}章推进日常戏份，尚未揭开谜底。`,
      });
    }
    const docs = await loadEarlyChaptersForContext({
      workPath,
      position: 13,
      bible: {
        entities: [],
        states: [],
        threads: [],
        knowledge: [],
        chapters: [],
        rollups: [],
        style: { contract: "", rules: [], voiceSamples: [] },
        pending: [],
      },
      view: { position: 13, entities: [], states: [], threads: [], knowledge: [], rollups: [] },
      hits: [],
      extraTerms: ["青铜令"],
      outlineText: "第13章追查青铜令去向",
    });
    assert.ok(docs.some((d) => d.chapter === "arc1-intro" && d.position === 1));
  });
});

test("stagePlanProposal/promotePlanProposal、候选谱系、定稿/历史/冲突门禁、技法库保存与导出", async () => {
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
    assert.equal(
      JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8")).title,
      "旧书名",
    );
    await promotePlanProposal(dir, staged.proposalId, lock, clock, staged);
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
    assert.equal(preview.nextChapterTitle, undefined);
    assert.equal(preview.diagnostics.hasLookahead, false);
    const planning = await previewChapterContext(dir, { chapterId: "ch-006", purpose: "plan" });
    assert.equal(planning.nextChapterTitle, "第7章 黎明搜捕");
  });

  // 候选谱系 + 三态设定沉淀 + LearningStore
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
    assert.equal(
      (await listCandidates(workPath, "C002"))[0].derivedFrom?.sourceHash,
      sha256(bodyB),
    );

    const accA = await acceptCandidate(
      workPath,
      {
        chapterId: "C001",
        candidateId: candA.candidateId,
        expectedCandidateRevision: (
          await fanqieCommands.readCandidate(workPath, "C001", candA.candidateId)
        ).revision,
        expectedRevision: ch1.meta.revision,
      },
      lock,
    );
    assert.equal(accA.staleDownstreamCandidates.length, 1);
    const accB = await acceptCandidate(
      workPath,
      {
        chapterId: "C001",
        candidateId: candB.candidateId,
        expectedCandidateRevision: (
          await fanqieCommands.readCandidate(workPath, "C001", candB.candidateId)
        ).revision,
        expectedRevision: accA.meta.revision,
      },
      lock,
    );
    assert.equal(accB.staleDownstreamCandidates.length, 0);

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

    const learnStore = createLearningStore(lock);
    const edit = {
      signature: "delete:filler-intro",
      kind: "delete",
      condition: "段首冗长铺垫",
      change: "删去铺垫",
      why: "紧凑",
      before: "其实说起来。",
      after: "他推门。",
    };
    for (let i = 0; i < 3; i++)
      await learnStore.record(workPath, [edit], {
        chapter: `ch-00${i + 1}`,
        nowIso: clock.iso(),
        proposeOnly: true,
      });
    assert.equal((await learnStore.read(workPath)).patterns[0].status, "proposed");
    assert.equal(
      (await learnStore.decide(workPath, edit.signature, "accept", clock.iso())).rules.length,
      1,
    );
    assert.equal(
      (await learnStore.decide(workPath, edit.signature, "dismiss", clock.iso())).state.patterns[0]
        .status,
      "dismissed",
    );
    await learnStore.record(workPath, [edit], {
      chapter: "ch-004",
      nowIso: clock.iso(),
      proposeOnly: false,
    });
    assert.equal((await learnStore.read(workPath)).patterns[0].status, "dismissed");
  });

  // 数据安全门禁、设定冲突竞态、内置库只读保护与导出预检
  await withTempDir("zhizhang-v421-", async (root) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-v421");
    const libRoot = path.join(root, "lib");
    await createWork(
      workPath,
      { id: "book-v421", title: "数据安全回归", grade: "standard" },
      lock,
      clock,
    );

    const sources = await listLibrarySources(libRoot);
    assert.equal(sources[0].builtin, true);
    const { cards, report } = await readLibraryCards(libRoot, sources[0].id);
    assert.ok(cards.length >= 60 && report.includes("按创作症状快速定位"));
    await assert.rejects(saveLibraryCards(libRoot, sources[0].id, cards, lock), (err) =>
      isAppError(err, "gate.denied"),
    );
    await importLibrarySource(libRoot, {
      id: "src-demo",
      title: "青崖样章",
      content: "第一章 雾起青崖\n沈砚指尖顿了顿，铜铃在风里轻轻一晃。",
    });
    const savedLib = await saveLibraryCards(
      libRoot,
      "src-demo",
      [
        {
          id: "c-edit-1",
          title: "微动作",
          category: "文风",
          layer: "line",
          dimension: "prose",
          pattern: "动作收束",
          example: "沈砚指尖顿了顿，铜铃在风里轻轻一晃",
          usage: "章末",
        },
      ],
      lock,
    );
    assert.equal(savedLib.cards[0].quoteStatus, "verified");

    await bindReferenceCards(
      workPath,
      libRoot,
      { sourceId: sources[0].id, cardIds: ["tech-open-01"], scope: "work" },
      clock.iso(),
      lock,
    );

    // 新建/大小写别名/空覆盖/history 上限 20 裁剪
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
          { chapterId: "ch-012", title: "x", body: "", createOnly: true },
          lock,
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    await assert.rejects(
      () =>
        saveChapter(
          workPath,
          { chapterId: "CH-012", title: "x", body: "", createOnly: true },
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
    assert.equal((await readChapter(workPath, "ch-012")).body, originalBody);

    const cleared = await saveChapter(
      workPath,
      { chapterId: "ch-012", body: "", expectedRevision: saved.meta.revision, allowEmpty: true },
      lock,
    );
    let rev = cleared.meta.revision;
    for (let i = 1; i <= 23; i += 1) {
      rev = (
        await saveChapter(
          workPath,
          { chapterId: "ch-012", body: `第 ${i} 版正文内容。`, expectedRevision: rev },
          lock,
        )
      ).meta.revision;
    }
    assert.ok(
      (await fs.readdir(path.join(workPath, "history"))).filter((f) => f.startsWith("ch-012-"))
        .length <= 20,
    );

    await assert.rejects(
      () => reviewChapter(workPath, { chapterId: "ch-012", verdict: "pass" }, lock),
      (err) => isAppError(err, "input.invalid"),
    );
    await assert.rejects(
      () =>
        reviewChapter(
          workPath,
          { chapterId: "ch-012", verdict: "pass", expectedRevision: "rev-stale" },
          lock,
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    const reviewed = await reviewChapter(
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

    await updateWorkSettings(workPath, { publishedThrough: "ch-010" }, lock);
    assert.equal((await getWork(workPath)).publishedThrough, "ch-010");
    await assert.rejects(updateWorkSettings(workPath, { publishedThrough: "" }, lock), (err) =>
      isAppError(err, "gate.denied"),
    );
    await fanqieCommands.updatePublicationProtection(
      workPath,
      { publishedThrough: "", confirmed: true },
      lock,
    );
    assert.equal((await getWork(workPath)).publishedThrough, undefined);

    // 导出楔子保留、围栏剔除、中文题号与 docx 保留文件名校验
    await saveChapter(workPath, { chapterId: "ch-000", title: "楔子", body: "楔子正文" }, lock);
    await saveChapter(
      workPath,
      {
        chapterId: "ch-001",
        title: "雨夜开场",
        body: '正文。\n```json\n{"debug":true}\n```\n**加粗**',
      },
      lock,
    );
    const ctxPreview = await previewChapterContext(
      workPath,
      { chapterId: "ch-001" },
      { libraryRoot: libRoot, lock },
    );
    assert.ok(ctxPreview.diagnostics.appliedCardIds.includes("tech-open-01"));

    const preflight = await preflightBookExport(workPath, { onlyFinal: false });
    assert.equal(preflight.ok, false);
    assert.ok(preflight.residueChapterIds.includes("ch-001"));
    await assert.rejects(exportWorkTxt(workPath, { onlyFinal: false, strict: true }), (err) =>
      isAppError(err, "gate.denied"),
    );
    const txt = await exportWorkTxt(workPath, {
      onlyFinal: false,
      strict: true,
      preview: true,
      numberFormat: "chinese",
    });
    assert.match(txt.content, /楔子\r?\n\r?\n楔子正文/);
    assert.ok(txt.content.includes("第一章 雨夜开场") && !txt.content.includes("debug"));
    await assert.rejects(
      exportWorkDocx(workPath, { outPath: path.join(root, "out.docx") }),
      (err) => isAppError(err, "input.invalid"),
    );

    // decideMany 部分跳过冲突 & 排队期间竞态冲突拦截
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
    await store.decideMany(
      workPath,
      seedItems.map((i) => i.id),
      "accept",
    );

    const mixed = await store.propose(
      workPath,
      [
        {
          type: "state.add",
          entry: {
            id: "st-2",
            entity: "ent-mc",
            field: "境界",
            value: "筑基",
            since: 5,
            mode: "replace",
            status: "confirmed",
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
    const mixedRes = await store.decideMany(
      workPath,
      mixed.map((i) => i.id),
      "accept",
    );
    assert.equal(mixedRes.applied, 1);
    assert.equal(mixedRes.skipped.length, 2);
    await assert.rejects(
      () => store.decide(workPath, mixed[2].id, "accept"),
      (err) => isAppError(err, "storage.conflict"),
    );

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
    await store.decide(workPath, raceItems[0].id, "accept");
    await assert.rejects(
      () => store.decide(workPath, raceItems[1].id, "accept"),
      (err) => isAppError(err, "storage.conflict"),
    );
  });
});
