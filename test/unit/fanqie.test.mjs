import test, { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION, formatTag, isReadableFormat } = await importTs(
  "packages/core/src/paths.ts",
);
const { loadRecentTargets, readJson } = await importTs("packages/core/src/fs/index.ts");
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { renderContextPacket } = await importTs("packages/core/src/agent/index.ts");
const { ArticleMetaSchema } = await importTs("packages/toutiao/src/storage/articles.ts");
const { createBibleStore } = await importTs("packages/fanqie/src/bible/index.ts");
const { detectOpConflict } = await importTs("packages/fanqie/src/bible/audit.ts");
const {
  buildChapterContext,
  buildChapterContextWithDiagnostics,
  extractMatchExcerpt,
  retrieveEarlyChapters,
} = await importTs("packages/fanqie/src/context/index.ts");
const { retrieveEarlyChaptersWithIdf } = await importTs("packages/fanqie/src/context/retrieval.ts");
const { normalizeVolumes, resolveChapterPlan } = await importTs(
  "packages/fanqie/src/domain/plan.ts",
);
const { alignSentences, splitSentences } = await importTs("packages/fanqie/src/learning/diff.ts");
const {
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  parseChineseNumber,
  splitLegacyChapters,
  splitLegacyChaptersDetailed,
} = await importTs("packages/fanqie/src/commands/import.ts");
const { resolvePreviousTextMode, filterLocatedIssues, gateDraft } = await importTs(
  "packages/fanqie/src/domain/draft-rules.ts",
);
const { loadEarlyChaptersForContext } = await importTs(
  "packages/fanqie/src/context/early-retrieval.ts",
);
const { saveChapter } = await importTs("packages/fanqie/src/commands/chapter.ts");
const { saveWorkPlan } = await importTs("packages/fanqie/src/commands/plan.ts");
const { createWork } = await importTs("packages/fanqie/src/commands/work.ts");
const { inferPaceFromGenre } = await importTs("packages/fanqie/src/domain/pace.ts");
const { formatInspectHintsForReview, inspectChapterText } = await importTs(
  "packages/fanqie/src/domain/inspect.ts",
);
const {
  BUILTIN_TECHNIQUE_SOURCE_ID,
  SYMPTOM_TECHNIQUE_INDEX,
  listBuiltinTechniqueCards,
  searchBuiltinTechniques,
} = await importTs("packages/fanqie/src/domain/builtin-techniques.ts");
const { toChineseChapterNumber } = await importTs(
  "packages/fanqie/src/commands/export-preflight.ts",
);
const {
  TechniqueCardSchema,
  auditTechniqueCards,
  scanSourceChapters,
  stratifiedSampleSource,
  verifyQuoteAgainstSource,
} = await importTs("packages/fanqie/src/domain/dissect.ts");
const { computeSerialBuffer } = await importTs("packages/fanqie/src/view/snapshot.ts");

function emptyBible() {
  return {
    entities: [],
    states: [],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };
}

test("format tag supports zhizhang/5.0 and backward-compatible zhizhang/4.0 while rejecting older tags", () => {
  assert.equal(FORMAT_VERSION, "zhizhang/5.0");
  assert.equal(formatTag("zhizhang/5.0"), "zhizhang/5.0");
  assert.equal(formatTag("zhizhang/4.0"), "zhizhang/4.0");
  assert.throws(() => formatTag("zhizhang/2.0"));
  assert.throws(() => formatTag("zhizhang/3.0"));
  assert.throws(() => formatTag("zhizhang/1.0"));
  assert.equal(isReadableFormat("zhizhang/5.0"), true);
  assert.equal(isReadableFormat("zhizhang/4.0"), true);
  assert.equal(isReadableFormat("zhizhang/2.0"), false);
  assert.equal(isReadableFormat("zhizhang/9.9"), false);
});

test("v4.0 recent targets, toutiao meta, and legacy 9-file bible auto-migrate seamlessly", async () => {
  await withTempDir("zz-v4-format-", async (dir) => {
    await fs.writeFile(
      path.join(dir, "recent.json"),
      JSON.stringify({
        format: "zhizhang/4.0",
        items: [{ mode: "fanqie", path: "/tmp/a", updatedAt: "2026-11-01T00:00:00Z" }],
      }),
    );
    const items = await loadRecentTargets({ ZHIZHANG_STATE_ROOT: dir });
    assert.equal(items.length, 1);

    const metaFile = path.join(dir, "meta.json");
    await fs.writeFile(
      metaFile,
      JSON.stringify({
        format: "zhizhang/4.0",
        id: "a1",
        genre: "短图文",
        driver: "资讯型",
        status: "初稿待改",
        rulesVersion: "4.0.0",
        history: [],
      }),
    );
    const meta = await readJson(metaFile, ArticleMetaSchema);
    assert.equal(meta.format, "zhizhang/4.0");
    assert.equal(meta.genre, "短图文");

    // 模拟旧版 9 分片 bible/*.json，首次读取自动合并为单文件 bible/bible.json 并归档至 .legacy-v4/
    const { createBibleStore } = await importTs("packages/fanqie/src/bible/store.ts");
    const workDir = path.join(dir, "legacy-work");
    const bibleDir = path.join(workDir, "bible");
    await fs.mkdir(bibleDir, { recursive: true });
    await fs.writeFile(
      path.join(bibleDir, "entities.json"),
      JSON.stringify([
        {
          id: "e1",
          kind: "character",
          name: "林默",
          aliases: [],
          summary: "旧版主角",
          facts: ["冷静"],
          locked: ["身份"],
          provenance: { source: "author", at: "2026-11-01T00:00:00Z" },
        },
      ]),
      "utf8",
    );
    const store = createBibleStore();
    const loaded = await store.read(workDir);
    assert.equal(loaded.entities.length, 1);
    assert.equal(loaded.entities[0].name, "林默");
    const singleRaw = JSON.parse(await fs.readFile(path.join(bibleDir, "bible.json"), "utf8"));
    assert.equal(singleRaw.format, "zhizhang/5.0");
    const archivedStat = await fs.stat(path.join(bibleDir, ".legacy-v4", "entities.json"));
    assert.equal(archivedStat.isFile(), true);
  });
});

test("context packet renders L5 retrieval and L6 reference blocks alongside L0-L4 chapter context", () => {
  const packet = buildChapterContext({
    chapterId: "ch-20",
    position: 20,
    outlineText: "主角重返旧城。",
    previousSummary: "上一章离开山谷。",
    previousBody: "夜色沉了下来。",
    bible: emptyBible(),
    view: { position: 20, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [{ position: 19, summary: "第19章摘要" }],
    budget: 4000,
    previousTextMode: { kind: "full", maxChars: 4000 },
  });

  packet.suffix.push(
    {
      id: "l5-retrieval",
      layer: 5,
      text: "【远期检索】第3章提到旧城暗门。",
      required: false,
      tokens: 18,
      reason: "关键词检索命中",
      source: { kind: "retrieval", ref: "ch-3" },
    },
    {
      id: "l6-reference",
      layer: 6,
      text: "【参考机制，不复制】双线并行节奏示范。",
      required: false,
      tokens: 20,
      reason: "绑定参考卡",
      source: { kind: "reference", ref: "card-1" },
    },
  );

  const rendered = renderContextPacket(packet);
  assert.ok(rendered.user.includes("上一章离开山谷"));
  assert.ok(rendered.user.includes("主角重返旧城"));
  assert.ok(rendered.user.includes("【远期检索】"));
  assert.ok(rendered.user.includes("【参考机制，不复制】"));
});

test("buildChapterContext natively assembles L5 retrieval and L6 reference blocks with IDF weighting", () => {
  const packet = buildChapterContext({
    chapterId: "ch-20",
    position: 20,
    outlineText: "主角重返旧城寻找暗门。",
    previousSummary: "上一章离开山谷。",
    previousBody: "夜色沉了下来。",
    bible: emptyBible(),
    view: { position: 20, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [{ position: 19, summary: "第19章摘要" }],
    earlyChapters: [
      {
        chapter: "ch-3",
        position: 3,
        summary: "旧城暗门线索初现",
        body: "旧城北墙下有一道暗门。",
        revision: "rev-3",
      },
    ],
    bookPlan: {
      title: "夜航",
      coreConflict: "旧城秘密",
      currentVolume: { volume: 1, title: "第一卷", summary: "初入旧城" },
    },
    referenceCards: [
      { id: "card-1", title: "双线悬疑", category: "节奏", pattern: "交替推进", usage: "控制悬念" },
    ],
    budget: 8000,
    previousTextMode: { kind: "full", maxChars: 4000 },
  });

  const suffixLayers = packet.suffix.map((b) => b.layer);
  const prefixLayers = packet.prefix.map((b) => b.layer);
  assert.ok(suffixLayers.includes(5));
  assert.ok(prefixLayers.includes(6));
  const rendered = renderContextPacket(packet);
  assert.ok(rendered.user.includes("旧城"));
  assert.ok(rendered.system.includes("参考机制，不复制"));

  const { idfMap: idf } = retrieveEarlyChaptersWithIdf("寻找玄铁令牌", [
    { chapter: "c1", position: 1, summary: "寻找", body: "只是寻常物件" },
    { chapter: "c2", position: 2, summary: "玄铁令牌", body: "一枚玄铁令牌" },
  ]);
  assert.ok(idf instanceof Map);
  assert.ok((idf.get("玄铁") ?? 0) >= (idf.get("寻找") ?? 0));
});

test("buildChapterContext respects tight budget, tracks included cards, and prioritizes static prefix", () => {
  const prov = { source: "author", at: "2026-01-01T00:00:00.000Z" };
  const hero = {
    id: "e-hero",
    kind: "character",
    name: "沈砚",
    aliases: ["砚哥"],
    summary: "药铺学徒，擅以铜铃辨煞。".repeat(20),
    locked: ["左手虎口有旧疤"],
    provenance: prov,
  };
  const bible = {
    ...emptyBible(),
    entities: [hero],
    states: [
      {
        id: "st-1",
        entity: "e-hero",
        field: "状态",
        value: "轻伤未愈，携铜铃在身".repeat(12),
        since: 2,
        mode: "replace",
        status: "confirmed",
        provenance: prov,
      },
    ],
    threads: [
      {
        id: "t-1",
        title: "古井封煞旧案",
        kind: "mystery",
        opened: 1,
        beats: [
          { chapter: 1, kind: "plant", note: "百年前州府封井的真正原因尚未揭晓。".repeat(8) },
        ],
        status: "open",
      },
    ],
    style: { contract: "克制凝练", rules: [], voiceSamples: [] },
  };

  const { packet, diagnostics } = buildChapterContextWithDiagnostics({
    chapterId: "ch-005",
    position: 5,
    outlineText: "第五章细纲：沈砚夜探青崖古井，核对铜铃与账簿。",
    previousBody: "第四章结尾正文内容。".repeat(8),
    bible,
    view: {
      position: 5,
      entities: bible.entities,
      states: bible.states,
      threads: bible.threads,
      knowledge: [],
    },
    hits: [{ entity: hero, count: 2, firstIndex: 0, matchedTerm: "沈砚" }],
    recentSummaries: [
      { position: 2, summary: "第二章摘要内容。".repeat(15) },
      { position: 3, summary: "第三章摘要内容。".repeat(15) },
      { position: 4, summary: "第四章摘要内容。".repeat(15) },
    ],
    earlyChapters: [
      { chapter: "ch-001", position: 1, summary: "沈砚雨夜初闻青崖古井铜铃声。".repeat(12) },
    ],
    bookPlan: { title: "云海闻铃", coreConflict: "镇妖失衡与旧案掩盖".repeat(8) },
    budget: 260,
    previousTextMode: { kind: "full", maxChars: 2000 },
  });

  assert.ok(packet.estimate <= 260 || packet.omitted.length > 0);
  assert.ok(packet.omitted.length > 0);
  assert.ok(packet.suffix.some((b) => b.source.kind === "outline"));
  assert.ok(diagnostics.utilization >= 0);

  const includedIds = [];
  const p2 = buildChapterContext({
    chapterId: "C010",
    position: 10,
    outlineText: "主角闯入藏经阁。",
    previousSummary: "第9章抵达山门。",
    previousBody: "夜风吹动檐铃。",
    bible: emptyBible(),
    view: { position: 10, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [
      { position: 7, summary: "较早摘要".repeat(25) },
      { position: 8, summary: "中段摘要".repeat(25) },
      { position: 9, summary: "最新前章摘要" },
    ],
    referenceCards: [
      {
        id: "craft-1",
        scope: "chapter",
        title: "短卡",
        category: "节奏",
        pattern: "快切镜头",
        usage: "开篇",
      },
      {
        id: "craft-2",
        scope: "chapter",
        title: "超长卡",
        category: "情绪",
        pattern: "超长说明".repeat(200),
        usage: "高潮",
      },
    ],
    onIncludedCards: (ids) => includedIds.push(...ids),
    budget: 340,
    previousTextMode: { kind: "full", maxChars: 200 },
  });
  assert.ok(renderContextPacket(p2).user.includes("最新前章摘要"));
  assert.deepEqual(includedIds, ["craft-1"]);
});

test("retrieveEarlyChapters invalidates BM25 token cache when equal-length body changes", () => {
  const docV1 = {
    chapter: "C003",
    position: 3,
    summary: "旧城线索",
    body: "主角在旧城北门捡到一枚普通铜钱。",
  };
  const docV2 = {
    chapter: "C003",
    position: 3,
    summary: "旧城线索",
    body: "主角在旧城北门捡到一枚玄铁令牌。",
  };
  assert.equal(docV1.body.length, docV2.body.length);

  assert.equal(retrieveEarlyChapters("寻找玄铁令牌", [docV1], 3).length, 0);
  const hits = retrieveEarlyChapters("寻找玄铁令牌", [docV2], 3);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].doc.chapter, "C003");
});

test("bible audit detects due_unpaid, forgotten_thread, knowledge_leak, and state_conflict with cache invalidation", async () => {
  await withTempDir("zhizhang-bible-audit-", async (dir) => {
    const clock = createFakeClock();
    const store = createBibleStore(createLockService(clock), clock);
    const prov = { source: "author", at: clock.iso() };
    const proposals = await store.propose(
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
    for (const p of proposals) {
      await store.decide(dir, p.id, "accept", { overrideConflict: true });
    }

    const firstRead = await store.read(dir);
    assert.equal(firstRead.entities.length, 1);
    const kinds = new Set(store.audit(firstRead, 12).map((i) => i.kind));
    assert.ok(kinds.has("due_unpaid"));
    assert.ok(kinds.has("forgotten_thread"));
    assert.ok(kinds.has("knowledge_leak"));
    assert.ok(kinds.has("state_conflict"));

    const more = await store.propose(
      dir,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "e-2",
            kind: "place",
            name: "青崖渡口",
            aliases: [],
            summary: "旧渡口",
            locked: [],
            provenance: prov,
          },
        },
      ],
      prov,
    );
    await store.decide(dir, more[0].id, "accept");
    assert.equal((await store.read(dir)).entities.length, 2);
  });
});

test("三级纲要 normalizeVolumes 与 resolveChapterPlan 支持按章覆写优先、幕进度与下章衔接预告", () => {
  const volumes = normalizeVolumes([
    {
      volume: 1,
      title: "第一卷 雾起青崖",
      summary: "初入州府追查沉案",
      startChapter: 1,
      endChapter: 20,
      entryCondition: "加急公文逼迫验井",
      exitGoal: "查出幕后黑手身份",
      acts: [
        { title: "第一幕 铜铃初鸣", goal: "查清封条来历", escalation: "证人失踪" },
        { title: "第二幕 暗巷伏击", goal: "反制周判官爪牙", climax: "钟楼对峙" },
      ],
    },
  ]);
  assert.equal(volumes[0].acts[0].id, "v1-a1");
  assert.equal(volumes[0].acts[0].endChapter, 10);
  assert.equal(volumes[0].acts[1].startChapter, 11);

  const outlines = [
    {
      position: 1,
      volume: 1,
      actId: "v1-a1",
      title: "雨夜闻铃",
      synopsis: "沈砚初至古井发现异常封条",
      conflict: "守卫阻拦验井",
      hook: "井底传来铜铃回响",
      involvedEntities: ["沈砚", "青崖古井"],
      payoffThreads: ["封条旧案"],
    },
    {
      position: 2,
      volume: 1,
      actId: "v1-a1",
      title: "失踪证人",
      synopsis: "老更夫连夜失踪，留下半页账册",
      conflict: "衙役抢先封锁现场",
      hook: "账册末尾出现沈砚师父名字",
    },
  ];
  const fromBook = resolveChapterPlan({ position: 1, volumes, outlines });
  assert.equal(fromBook.outlineSource, "book-outline");
  assert.deepEqual(fromBook.actProgress, { index: 1, total: 10 });
  assert.equal(fromBook.nextChapter?.position, 2);

  const overridden = resolveChapterPlan({
    position: 1,
    volumes,
    outlines,
    chapterOverride: "作者手写自定义细纲：改写为白昼开局。",
  });
  assert.equal(overridden.outlineSource, "chapter-override");
  assert.ok(overridden.outlineText.includes("白昼开局"));
});

test("双层记忆：asOf 去重、按章过滤 rollups、1 跳关联扩展与铁律强锁冲突拦截", () => {
  const store = createBibleStore(createLockService());
  const prov = { source: "author", at: "2026-11-28T00:00:00Z" };
  const hero = {
    id: "e-hero",
    kind: "character",
    name: "沈砚",
    aliases: [],
    summary: "巡夜主簿",
    locked: ["从不背叛师门", "右手持青铜铃"],
    related: ["e-mentor"],
    provenance: prov,
  };
  const mentor = {
    id: "e-mentor",
    kind: "character",
    name: "陆玄",
    aliases: [],
    summary: "失踪多年的师父",
    locked: ["十年前已隐退"],
    provenance: prov,
  };
  const bible = {
    entities: [hero, mentor],
    states: [
      {
        id: "s1",
        entity: "e-hero",
        field: "位置",
        value: "青崖县",
        since: 1,
        mode: "replace",
        status: "confirmed",
        provenance: prov,
      },
      {
        id: "s2",
        entity: "e-hero",
        field: "位置",
        value: "州府大牢",
        since: 5,
        mode: "replace",
        status: "confirmed",
        provenance: prov,
      },
    ],
    threads: [],
    knowledge: [
      { id: "k1", fact: "古井真相", holder: "e-hero", level: "不知", since: 1 },
      { id: "k2", fact: "古井真相", holder: "e-hero", level: "知情", since: 6 },
    ],
    chapters: [],
    rollups: [
      {
        id: "r1",
        scope: "act",
        volume: 1,
        title: "第一幕",
        startChapter: 1,
        endChapter: 5,
        summary: "封条造假曝光。",
        keyTurns: [],
        openThreads: [],
        provenance: prov,
      },
      {
        id: "r2",
        scope: "act",
        volume: 1,
        title: "第二幕",
        startChapter: 6,
        endChapter: 12,
        summary: "未到章节摘要。",
        keyTurns: [],
        openThreads: [],
        provenance: prov,
      },
    ],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };

  const viewAt8 = store.asOf(bible, 8);
  assert.equal(viewAt8.states[0].value, "州府大牢");
  assert.equal(viewAt8.knowledge[0].level, "知情");
  assert.equal(viewAt8.rollups?.length, 1);

  const hits = store.match(viewAt8, ["沈砚推开牢门"]);
  const expanded = store.expandRelated(viewAt8, hits, 4);
  assert.equal(expanded.length, 2);
  assert.equal(expanded[1].related, true);

  assert.equal(
    detectOpConflict(bible, {
      type: "entity.upsert",
      entity: { ...hero, locked: ["右手持青铜铃"] },
    }),
    "lock:e-hero",
  );
  assert.equal(
    detectOpConflict(bible, {
      type: "state.add",
      entry: {
        id: "s-bad",
        entity: "e-hero",
        field: "立场",
        value: "已经背叛师门",
        since: 8,
        mode: "replace",
        status: "planned",
        provenance: prov,
      },
    }),
    "lock:e-hero",
  );
});

test("上下文引擎：动静分层缓存、L1 配额、远到近排序与关键词窗口摘录", () => {
  const prov = { source: "author", at: "2026-11-28T00:00:00Z" };
  const worldRule = {
    id: "e-rule",
    kind: "rule",
    name: "古铃规则",
    aliases: [],
    summary: "铜铃震煞必须以血为引",
    locked: ["一日最多鸣响三次"],
    global: true,
    provenance: prov,
  };
  const hero = {
    id: "e-hero",
    kind: "character",
    name: "沈砚",
    aliases: [],
    summary: "巡夜主簿",
    locked: ["左袖藏铜匙"],
    provenance: prov,
  };
  const bible = {
    entities: [worldRule, hero],
    states: [],
    threads: [
      {
        id: "t-due",
        title: "州府秘档",
        kind: "mystery",
        opened: 1,
        plannedPayoff: 10,
        beats: [{ chapter: 1, kind: "plant", note: "秘档失窃" }],
        status: "open",
      },
    ],
    knowledge: [{ id: "k1", fact: "秘档在钟楼", holder: "沈砚", level: "不知", since: 2 }],
    chapters: [],
    rollups: [
      {
        id: "r1",
        scope: "act",
        volume: 1,
        title: "第一幕",
        startChapter: 1,
        endChapter: 5,
        summary: "查明古井封条造假。",
        keyTurns: [],
        openThreads: ["州府秘档"],
        provenance: prov,
      },
    ],
    style: {
      contract: "短句留白，动作推进。",
      rules: ["禁用心理独白说教"],
      voiceSamples: ["雨打窗棂，铜铃低鸣一声，沈砚抬眼看向门缝。"],
    },
    pending: [],
  };

  const { packet, diagnostics } = buildChapterContextWithDiagnostics({
    chapterId: "C010",
    position: 10,
    outlineText: "第十章细纲：沈砚夜闯钟楼寻找州府秘档。",
    previousSummary: "第九章拿到钟楼钥匙。",
    previousBody: "第九章超长尾段内容。".repeat(300),
    handoffText: "时间与落点：丑时钟楼外。",
    bible,
    view: {
      position: 10,
      entities: bible.entities,
      states: [],
      threads: bible.threads,
      knowledge: bible.knowledge,
      rollups: bible.rollups,
    },
    hits: [{ entity: hero, count: 2, firstIndex: 0, matchedTerm: "沈砚" }],
    recentSummaries: [{ position: 9, summary: "第九章拿到钟楼钥匙" }],
    bookPlan: {
      title: "云海闻铃",
      genre: "悬疑",
      pace: "slow",
      coreConflict: "镇妖失衡",
      currentVolume: { volume: 1, title: "雾起青崖", summary: "初入州府" },
      currentAct: {
        id: "v1-a2",
        title: "第二幕",
        startChapter: 6,
        endChapter: 12,
        summary: "夜探钟楼",
      },
      nextChapter: { chapter: 11, title: "黎明搜捕", goal: "周判官封城搜查" },
    },
    budget: 2400,
    previousTextMode: { kind: "full", maxChars: 6000 },
  });

  const rendered = renderContextPacket(packet);
  assert.ok(rendered.system.includes("一日最多鸣响三次"));
  assert.ok(rendered.system.includes("雨打窗棂，铜铃低鸣一声"));
  assert.ok(rendered.system.includes("查明古井封条造假"));
  assert.equal(packet.suffix.at(-1)?.id, "l0-task");
  assert.ok(rendered.user.includes("下章衔接预览"));
  assert.ok(rendered.user.includes("秘档在钟楼"));
  assert.ok(rendered.user.includes("左袖藏铜匙"));
  assert.ok(diagnostics.prefixTokens > 0 && diagnostics.suffixTokens > 0);

  const longDoc = `${"无关铺垫段落。".repeat(80)}沈砚在城隍庙石碑后发现了半枚玄铁铜匙，上面刻着州府密文。${"后续描写。".repeat(80)}`;
  assert.ok(extractMatchExcerpt(longDoc, "城隍庙 玄铁铜匙", 120).includes("玄铁铜匙"));
});

test("番茄前文截断、存稿计算、旧书导入（含 一零一/一百十 与 UTF-16 BOM）及续写前缀锁定", () => {
  assert.deepEqual(resolvePreviousTextMode("full", "economy"), { kind: "full", maxChars: 6000 });
  assert.deepEqual(resolvePreviousTextMode("tail", "premium"), { kind: "tail", chars: 1800 });
  assert.deepEqual(resolvePreviousTextMode("auto", "economy"), { kind: "tail", chars: 1500 });
  assert.deepEqual(resolvePreviousTextMode("auto", "standard"), { kind: "full", maxChars: 4000 });

  const buf = computeSerialBuffer(
    [
      { id: "C001", position: 1, status: "final", wordCount: 3000 },
      { id: "C002", position: 2, status: "final", wordCount: 3200 },
      { id: "C003", position: 3, status: "final", wordCount: 4100 },
      { id: "C004", position: 4, status: "drafted", wordCount: 2800 },
      { id: "C005", position: 5, status: "final", wordCount: 4400 },
    ],
    { publishedThrough: "C002" },
  );
  assert.equal(buf.continuousFinalCount, 1);
  assert.deepEqual(buf.postGapFinalChapters, ["C005"]);
  assert.equal(
    computeSerialBuffer([{ id: "C001", position: 1, status: "final", wordCount: 4200 }], {
      dailyTargetChars: 4000,
    }).publishableDays,
    1,
  );

  assert.equal(parseChineseNumber("一"), 1);
  assert.equal(parseChineseNumber("十二"), 12);
  assert.equal(parseChineseNumber("一百零二"), 102);
  assert.equal(parseChineseNumber("一零一"), 101);
  assert.equal(parseChineseNumber("一百十"), 110);
  assert.equal(parseChineseNumber("两千零三十五"), 2035);
  assert.equal(parseChineseNumber("非法"), null);

  const utf8Bom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("第一章 雨夜", "utf8"),
  ]);
  assert.equal(decodeTextBuffer(utf8Bom), "第一章 雨夜");
  assert.equal(decodeTextBufferWithEncoding(utf8Bom).encoding, "utf-8-bom");

  const utf16leBom = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from("第一章 晨光", "utf16le"),
  ]);
  assert.equal(decodeTextBuffer(utf16leBom), "第一章 晨光");
  assert.equal(decodeTextBufferWithEncoding(utf16leBom).encoding, "utf-16le");

  const detailed = splitLegacyChaptersDetailed(
    "三百年前，天地灵气骤绝。\n\n第一卷 潜龙在渊\n\n第1章 初入青云\n少年推开山门。\n第2章 空白占位\n第3章 正式交锋\n剑光掠过青石台。",
  );
  assert.equal(detailed.hasPrelude, true);
  assert.equal(detailed.chunks[0].kind, "prelude");
  assert.deepEqual(detailed.emptyHeadings, ["第2章 空白占位"]);
  assert.equal(splitLegacyChapters("第一百零二章 决战\n正文。\n第3章 破局\n尾声。").length, 2);

  assert.deepEqual(splitSentences("“你确定？”“真的吗……”她笑了。"), [
    "“你确定？”",
    "“真的吗……”",
    "她笑了。",
  ]);
  assert.deepEqual(splitSentences("他顿了顿……还是走了。"), ["他顿了顿……还是走了。"]);
  assert.equal(alignSentences("旧句。", 'He said "go" and "run".')[0].kind, "dialogue");
});

describe("拆书测绘、引文核验与技法填充内核", () => {
  it("多章长篇文本 → 按章界识别并执行开篇/中段/收尾分层抽样", () => {
    const chapters = Array.from({ length: 14 }, (_, i) => {
      const idx = i + 1;
      const ending =
        idx % 2 === 0 ? "警报骤然响起，暗门轰然坍塌。" : "门后站着的究竟是谁？他停下了脚步。";
      return `第${idx}章 风起青崖${idx}\n沈砚推开药铺木门，听见檐角铜铃作响。\n${ending}`;
    }).join("\n\n");

    const scanned = scanSourceChapters(chapters);
    assert.equal(scanned.length, 14);
    assert.match(scanned[0].hookType, /悬念提问型/);
    assert.match(scanned[1].hookType, /危机降临型/);

    const report = stratifiedSampleSource(chapters, 7, 2000);
    assert.equal(report.chapterCount, 14);
    assert.equal(report.sampledCount, 7);
    assert.equal(report.readScope, "sampled");
    assert.ok(report.chunks[0].includes("第1章"));
    assert.ok(report.chunks[report.chunks.length - 1].includes("第14章"));
  });

  it("技法卡引文核验 → 精准区分逐字命中、部分命中与未核验", () => {
    const source = [
      "第一章 雾起青崖",
      "沈砚把最后一只铜铃挂上檐角时，街口那辆青布马车正好停在药铺门前。",
      "车里传出的声音不高，却压过了雨打芭蕉的碎响。",
    ].join("\n");

    assert.equal(
      verifyQuoteAgainstSource(source, "街口那辆青布马车正好停在药铺门前").sourceLine,
      2,
    );
    assert.equal(
      verifyQuoteAgainstSource(source, "街口那辆青布马车正好停在茶馆门前").status,
      "partial",
    );
    assert.equal(
      verifyQuoteAgainstSource(source, "这段台词完全是模型编造的句子").status,
      "unverified",
    );

    const audited = auditTechniqueCards(source, [
      { id: "c1", example: "车里传出的声音不高，却压过了雨打芭蕉的碎响" },
      { id: "c2", example: "完全不存在于原文的杜撰引文" },
    ]);
    assert.equal(audited.stats.verified, 1);
    assert.equal(audited.stats.unverified, 1);
  });

  it("章节上下文组装 → 场景实操卡晋升 l2-craft，全书宏观卡保留在 l6", () => {
    const packet = buildChapterContext({
      chapterId: "ch-002",
      position: 2,
      outlineText: "沈砚追查古井玉牌来源",
      bible: emptyBible(),
      view: { asOf: 2, entities: [], states: [], threads: [], knowledge: [] },
      hits: [],
      recentSummaries: [],
      referenceCards: [
        {
          id: "craft-1",
          title: "看足筹码再掀桌",
          category: "冲突",
          scope: "chapter",
          layer: "scene",
          dimension: "rhythm",
          pattern: "先亮出对手明面筹码，再通过反常细节完成反制",
          steps: ["展示对手压迫", "埋入反常物证", "以最小动作掀翻局面"],
          mustNotCopy: ["原作人物名"],
          failWhen: "主角没有事先掌握可验证底牌",
          usage: "谈判对峙场",
        },
        {
          id: "macro-1",
          title: "双线悬疑卷结构",
          category: "结构",
          scope: "work",
          layer: "book",
          pattern: "明线破案、暗线揭身世",
          usage: "全书节奏",
        },
      ],
      budget: 8000,
      previousTextMode: { kind: "tail", chars: 800 },
    });
    const craft = packet.suffix.find((b) => b.id === "l2-craft");
    const macro = packet.prefix.find((b) => b.id === "l6-macro-cards");
    assert.ok(craft && craft.layer === 2 && craft.text.includes("严禁照搬：原作人物名"));
    assert.ok(macro && macro.text.includes("双线悬疑卷结构"));
  });

  it("正文机械质检与 gateDraft：硬错误拦截、对话引号隔离全知线索与风格密度提示", () => {
    const hardBody = "林川走进大厅。\n\n<!-- TODO -->\n**加粗词** 令旁人停下。\n```\ncode\n```";
    const hardReport = inspectChapterText(hardBody, { pace: "fast" });
    assert.equal(hardReport.passed, false);
    const codes = new Set(hardReport.hardIssues.map((i) => i.code));
    assert.equal(codes.has("residue_html_comment"), true);
    assert.equal(codes.has("residue_code_fence"), true);
    assert.equal(codes.has("markdown_bold"), true);

    const gated = gateDraft(
      { title: "第一章", body: hardBody.repeat(20) },
      { targetWords: 100, pace: "fast" },
    );
    assert.equal(gated.passed, false);
    assert.ok(gated.hits.some((h) => h.includes("裸露Markdown粗体")));
    assert.ok(gated.metrics && gated.metrics.hanCount > 0);

    // 对话引号内包含全知句式不应误杀为叙述视角越界
    const quoteOnly = `“要知道，两人并不知道的事多着呢。”他把茶盏搁回桌面。`.repeat(60);
    const quoteReport = inspectChapterText(quoteOnly, { pace: "fast" });
    assert.equal(quoteReport.passed, true);
    assert.equal(
      quoteReport.softHints.some((h) => h.code === "omniscient_cue"),
      false,
    );

    // 叙述段真出现全知词 + 残废标点 + 长章快爽低对话应触发软线索
    const softBody =
      "林川低头看表？。两人并不知道，窗外站着老周。\n\n" +
      "雨落在青石板上，水汽顺着门槛漫进前堂。".repeat(120);
    const softReport = inspectChapterText(softBody, { pace: "fast" });
    const softCodes = new Set(softReport.softHints.map((h) => h.code));
    assert.equal(softCodes.has("broken_punct"), true);
    assert.equal(softCodes.has("omniscient_cue"), true);
    assert.equal(softCodes.has("flat_long_chapter"), true);
    assert.equal(softCodes.has("low_dialogue_fast_pace"), true);
    const hintText = formatInspectHintsForReview(softReport);
    assert.ok(hintText.includes("严禁做全局正则盲替"));
  });

  it("中文数字章号、四档节奏识别与内置 9 类技法库校验", () => {
    assert.equal(toChineseChapterNumber(1), "一");
    assert.equal(toChineseChapterNumber(10), "十");
    assert.equal(toChineseChapterNumber(11), "十一");
    assert.equal(toChineseChapterNumber(20), "二十");
    assert.equal(toChineseChapterNumber(100), "一百");
    assert.equal(toChineseChapterNumber(101), "一百零一");
    assert.equal(toChineseChapterNumber(110), "一百一十");
    assert.equal(toChineseChapterNumber(1005), "一千零五");

    assert.equal(inferPaceFromGenre("悬疑脑洞 / 规则怪谈"), "layered");
    assert.equal(inferPaceFromGenre("无限流"), "layered");
    assert.equal(inferPaceFromGenre("历史权谋"), "steady");
    assert.equal(inferPaceFromGenre("历史脑洞"), "fast");
    assert.equal(inferPaceFromGenre("都市日常"), "slow");
    assert.equal(inferPaceFromGenre("悬疑刑侦"), "steady");

    assert.equal(BUILTIN_TECHNIQUE_SOURCE_ID, "builtin-fanqie-techniques");
    const cards = listBuiltinTechniqueCards();
    assert.equal(cards.length, 70);
    cards[0].steps?.push("mutated-step");
    assert.notEqual(listBuiltinTechniqueCards()[0].steps?.at(-1), "mutated-step");
    const categories = new Set(cards.map((c) => c.category));
    assert.equal(categories.size, 9);
    const idSet = new Set(cards.map((c) => c.id));
    assert.equal(idSet.size, cards.length);
    for (const c of cards) TechniqueCardSchema(c, c.id);

    // 紧邻引号的残废标点应检出；小写 xxx 应拦截；正常“待写的信/尚待完善”不误杀
    const quotePunct = inspectChapterText(
      "他问道：“真是这样？。”她冷笑：“别急！。”" + "茶凉了，她把杯盏放回木桌。".repeat(30),
      { pace: "fast" },
    );
    assert.equal(
      quotePunct.softHints.some((h) => h.code === "broken_punct"),
      true,
    );
    const lowerXxx = gateDraft(
      { title: "第一章", body: "这里有个 xxx 占位。".repeat(20) },
      { targetWords: 100, pace: "fast" },
    );
    assert.equal(lowerXxx.passed, false);
    const normalProse = gateDraft(
      { title: "第一章", body: "桌上放着一封待写的信，账目尚待完善，她慢慢研墨。".repeat(15) },
      { targetWords: 350, pace: "fast" },
    );
    assert.equal(normalProse.passed, true);

    const openHits = searchBuiltinTechniques("开头不抓人");
    assert.ok(openHits.symptomMatches.length >= 1);
    assert.ok(openHits.cards.some((c) => c.id === "tech-open-01"));

    const midHits = searchBuiltinTechniques("中段重复");
    assert.ok(midHits.cards.some((c) => c.id === "tech-gold-02" || c.id === "tech-pay-02"));

    // Wave 2: 70/70 技法全覆盖 + 中文口语查询扩展
    const indexedIds = new Set(SYMPTOM_TECHNIQUE_INDEX.flatMap((e) => e.cardIds));
    for (const c of cards) {
      assert.ok(
        indexedIds.has(c.id),
        `technique ${c.id} must be indexed in SYMPTOM_TECHNIQUE_INDEX`,
      );
    }
    const winHits = searchBuiltinTechniques("主角一直赢没有波折");
    assert.ok(
      winHits.cards.length >= 1,
      "natural Chinese symptom query should match technique cards",
    );

    // Wave 2: 审读 omission lens 保留遗漏型缺陷并继续拦截孤立幻觉引文
    const omRes = filterLocatedIssues(
      [
        {
          kind: "continuity",
          quote: "",
          issue: "章纲要求回收旧玉佩线索，但本章未写及",
          fix: "在第二场补足林川摸出玉佩交割的一拍",
          omission: true,
        },
        {
          kind: "reader",
          quote: "正文里根本不存在的一句话",
          issue: "假问题",
          fix: "删掉",
        },
      ],
      "林川推开门，屋内只有一盏油灯。",
    );
    assert.equal(omRes.value.length, 1);
    assert.equal(omRes.value[0].omission, true);
    assert.equal(omRes.notes.length, 1);

    // Wave 2: L2>L6 优先级、L3 上限排序、Rollup 新近优先正序输出、L1 句边界贴合与 voiceAnchor
    const baseBible = emptyBible();
    const richEntities = Array.from({ length: 75 }, (_, i) => ({
      id: `ent-${i}`,
      kind: "character",
      name: i === 70 ? "顾清霜" : `路人${i}`,
      aliases: [],
      summary: `设定描述${i}`,
      ...(i === 70 ? { voiceAnchor: "冷淡简短，反问结尾" } : {}),
      locked: [],
      provenance: { source: "plan", at: "2026-01-01T00:00:00Z" },
    }));
    baseBible.entities = richEntities;

    const tightPacket = buildChapterContext({
      chapterId: "ch-030",
      position: 30,
      outlineText: "顾清霜在旧祠堂拆穿账目",
      previousBody:
        "前半段铺垫很多日常琐事。\n\n顾清霜坐在廊下慢慢磨墨，手里攥着那本旧账。这是第二句完整内容。第三句补充细节。".repeat(
          15,
        ),
      bible: baseBible,
      view: {
        position: 30,
        entities: richEntities,
        states: [],
        threads: Array.from({ length: 25 }, (_, i) => ({
          id: `th-${i}`,
          title: i === 24 ? "到期核心旧账" : `日常线${i}`,
          kind: "foreshadow",
          opened: i + 1,
          ...(i === 24 ? { plannedPayoff: 30 } : {}),
          beats: [{ chapter: i + 1, kind: "plant", note: "埋下" }],
          status: "open",
        })),
        knowledge: Array.from({ length: 30 }, (_, i) => ({
          id: `kn-${i}`,
          fact: `秘密${i}`,
          holder: i === 29 ? "顾清霜" : `路人${i}`,
          level: "不知",
          since: i + 1,
        })),
        rollups: [
          {
            id: "r1",
            scope: "act",
            volume: 1,
            actId: "v1-a1",
            title: "早期幕",
            startChapter: 1,
            endChapter: 10,
            summary: "早期风波",
            keyTurns: [],
            openThreads: [],
            provenance: { source: "plan", at: "2026-01-01T00:00:00Z" },
          },
          {
            id: "r2",
            scope: "act",
            volume: 1,
            actId: "v1-a2",
            title: "近期幕",
            startChapter: 11,
            endChapter: 25,
            summary: "近期关键大案收尾",
            keyTurns: ["当众对账"],
            openThreads: [],
            provenance: { source: "plan", at: "2026-01-01T00:00:00Z" },
          },
        ],
      },
      hits: [
        {
          entity: richEntities[70],
          count: 3,
          firstIndex: 0,
          matchedTerm: "顾清霜",
        },
      ],
      recentSummaries: [],
      referenceCards: Array.from({ length: 6 }, (_, i) => ({
        id: `macro-${i}`,
        title: `宏观参考${i}`,
        category: "结构",
        layer: "book",
        pattern: "复杂长线模式描述".repeat(12),
        usage: "长线使用参考".repeat(8),
      })),
      budget: 2400,
      previousTextMode: { kind: "tail", chars: 260 },
    });
    const rendered = renderContextPacket(tightPacket);
    assert.ok(
      rendered.user.includes("顾清霜"),
      "L2 entity must survive tight budget before L6 macro cards",
    );
    assert.ok(rendered.user.includes("声线：冷淡简短"), "voiceAnchor should render in L2");
    assert.ok(rendered.user.includes("到期核心旧账"), "due thread must be kept in capped L3");
    assert.ok(rendered.system.includes("近期幕"), "newest rollup should win under tight budget");
  });

  it("Wave 2: FTS5 early-chapter retrieval + auto milestone rollup", async () => {
    await withTempDir("zz-w2-fts-", async (dir) => {
      const workPath = path.join(dir, "qingtong");
      await createWork(workPath, { id: "qingtong", title: "青铜令" });
      await saveWorkPlan(workPath, {
        volumes: [
          {
            volume: 1,
            title: "初入迷局",
            summary: "查清青铜令失窃",
            startChapter: 1,
            endChapter: 13,
            acts: [{ id: "v1-a1", title: "第一幕", startChapter: 1, endChapter: 13, goal: "查账" }],
          },
        ],
      });
      await saveChapter(workPath, {
        chapterId: "ch-001",
        title: "雨夜遗失",
        body: "沈砚在北门当铺看见一枚刻着霜纹的青铜令，当铺掌柜悄悄收进铁匣。",
        status: "final",
      });
      for (let pos = 2; pos <= 13; pos++) {
        await saveChapter(workPath, {
          chapterId: `ch-${String(pos).padStart(3, "0")}`,
          title: `日常第${pos}章`,
          body: `第${pos}章描写城南茶肆的常规生意往来与普通账目核对。`,
          status: "final",
        });
      }
      const baseBible = emptyBible();
      const earlyDocs = await loadEarlyChaptersForContext({
        workPath,
        position: 14,
        bible: baseBible,
        view: { position: 14, entities: [], states: [], threads: [], knowledge: [], rollups: [] },
        hits: [],
        extraTerms: ["青铜令"],
        outlineText: "第14章再度追踪当铺里的青铜令下落",
      });
      assert.ok(earlyDocs.some((d) => d.chapter === "ch-001" && d.body?.includes("铁匣")));
    });
  });

  it("作者态 entity.upsert 支持编辑别名/清空声线，ledger 保留增量合并且 thread 可重开", async () => {
    const { applyBibleOp, asOfBible } = await importTs("packages/fanqie/src/bible/view.ts");
    const bible = emptyBible();
    const authorProv = { source: "author", at: "2026-01-01T00:00:00Z" };
    const ledgerProv = { source: "ledger", chapter: 2, at: "2026-01-02T00:00:00Z" };

    applyBibleOp(bible, {
      type: "entity.upsert",
      entity: {
        id: "ent-a",
        kind: "character",
        name: "沈砚",
        aliases: ["砚哥", "旧称"],
        summary: "原摘要",
        voiceAnchor: "低声冷笑",
        locked: ["铁律一"],
        provenance: authorProv,
      },
    });
    // ledger 增量保留旧别名与声线
    applyBibleOp(bible, {
      type: "entity.upsert",
      entity: {
        id: "ent-a",
        kind: "character",
        name: "沈砚",
        aliases: ["沈大夫"],
        summary: "",
        locked: [],
        provenance: ledgerProv,
      },
    });
    assert.deepEqual(bible.entities[0].aliases, ["砚哥", "旧称", "沈大夫"]);
    assert.equal(bible.entities[0].voiceAnchor, "低声冷笑");

    // 作者编辑可覆盖别名并清空声线
    applyBibleOp(bible, {
      type: "entity.upsert",
      entity: {
        id: "ent-a",
        kind: "character",
        name: "沈砚",
        aliases: ["沈大夫"],
        summary: "修订后摘要",
        locked: ["铁律一"],
        provenance: authorProv,
      },
    });
    assert.deepEqual(bible.entities[0].aliases, ["沈大夫"]);
    assert.equal(bible.entities[0].summary, "修订后摘要");
    assert.equal(bible.entities[0].voiceAnchor, undefined);

    // 伏笔标记回收与重新打开同步反映在 asOfBible 快照里
    applyBibleOp(bible, {
      type: "thread.upsert",
      thread: {
        id: "th-reopen",
        title: "青铜令暗线",
        kind: "foreshadow",
        opened: 1,
        beats: [
          { chapter: 1, kind: "plant", note: "埋下" },
          { chapter: 4, kind: "pay", note: "收回" },
        ],
        status: "paid",
      },
    });
    assert.equal(asOfBible(bible, 6).threads.length, 0);
    applyBibleOp(bible, {
      type: "thread.upsert",
      thread: {
        id: "th-reopen",
        title: "青铜令暗线",
        kind: "foreshadow",
        opened: 1,
        beats: [{ chapter: 1, kind: "plant", note: "埋下" }],
        status: "open",
      },
    });
    assert.equal(asOfBible(bible, 6).threads.length, 1);
    assert.equal(bible.threads[0].status, "open");
  });

  it("Wave 4 只读 Fanqie MCP Server 仅暴露安全只读工具与 zhizhang://work/* 资源", async () => {
    const { createFanqieMcpServer } = await importTs("packages/fanqie/src/mcp/index.ts");
    const { commands } = await importTs("packages/fanqie/src/index.ts");

    await withTempDir("zz-mcp-", async (tmp) => {
      const workPath = path.join(tmp, "夜航船");
      await commands.createWork(workPath, { id: "w-mcp", title: "夜航船", grade: "standard" });
      await commands.saveWorkPlan(workPath, {
        outlines: [
          {
            position: 1,
            title: "雾港开锣",
            synopsis: "沈砚登船查账",
            conflict: "账目被篡改",
            hook: "舱底密匣",
          },
        ],
      });
      await commands.saveChapter(workPath, {
        chapterId: "ch-001",
        title: "第一章 雾港开锣",
        body: "夜雾漫过码头，沈砚提灯走进货舱，铁匣上的封条已经裂开半寸。",
      });

      const server = createFanqieMcpServer({
        workPath,
        skillRoots: { builtinDir: path.join(process.cwd(), "packages/fanqie/skills") },
      });

      assert.equal(
        await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }),
        null,
      );
      const initRes = await server.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      });
      assert.equal(initRes?.result?.serverInfo?.name, "zhizhang-fanqie-mcp");

      const listToolsRes = await server.handleMessage({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      const toolNames = listToolsRes.result.tools.map((t) => t.name);
      assert.ok(toolNames.includes("work_read"));
      assert.ok(toolNames.includes("chapter_read"));
      assert.ok(toolNames.includes("bible_query"));
      assert.ok(toolNames.includes("work_search"));
      assert.ok(toolNames.includes("context_build"));
      assert.ok(toolNames.includes("quality_gate"));
      assert.equal(toolNames.includes("draft_stage"), false);
      assert.equal(toolNames.includes("plan_stage"), false);
      assert.equal(toolNames.includes("patch_propose"), false);
      assert.equal(toolNames.includes("propose_mutation"), false);

      const searchCall = await server.handleMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "work_search",
          arguments: { scope: "chapters", query: "铁匣" },
        },
      });
      assert.equal(searchCall.result.isError, undefined);
      assert.ok(searchCall.result.content[0].text.includes("ch-001"));

      const blockedCall = await server.handleMessage({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "propose_mutation", arguments: {} },
      });
      assert.equal(blockedCall.result.isError, true);

      const resList = await server.handleMessage({
        jsonrpc: "2.0",
        id: 5,
        method: "resources/list",
      });
      assert.ok(resList.result.resources.some((r) => r.uri === "zhizhang://work/chapters/ch-001"));

      const readCh = await server.handleMessage({
        jsonrpc: "2.0",
        id: 6,
        method: "resources/read",
        params: { uri: "zhizhang://work/chapters/ch-001" },
      });
      assert.ok(readCh.result.contents[0].text.includes("铁匣上的封条"));

      const badRes = await server.handleMessage({
        jsonrpc: "2.0",
        id: 7,
        method: "resources/read",
        params: { uri: "zhizhang://work/chapters/../../secret" },
      });
      assert.equal(badRes.error?.code, -32602);
    });
  });

  it("L5 早期章节 FTS5 检索兼容非 ch-NNN 自定义章节编号", async () => {
    const { commands } = await importTs("packages/fanqie/src/index.ts");
    await withTempDir("zz-l5-custom-", async (tmp) => {
      const workPath = path.join(tmp, "自定义编号");
      await commands.createWork(workPath, { id: "w-c", title: "自定义编号", grade: "standard" });
      await commands.saveChapter(workPath, {
        chapterId: "arc1-intro",
        title: "序幕 青铜令现世",
        body: "沈砚在旧码头捡起那枚刻着青铜令暗纹的铜牌，风灯骤灭。",
      });
      for (let i = 2; i <= 12; i += 1) {
        await commands.saveChapter(workPath, {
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

  it("V4.1 热态真相源、品味样段上限(4)、跨章接缝/面板/风格指纹/参考超载纯TS诊断", async () => {
    const fanqieMod = await importTs("packages/fanqie/src/index.ts");
    const { commands, inspectSeam, tracePanels, compareStyleProfile, auditBookRefs } = fanqieMod;
    await withTempDir("zz-v41-domain-", async (tmp) => {
      const workPath = path.join(tmp, "热态测试");
      const clock = createFakeClock();
      const lock = createLockService(clock);
      await commands.createWork(workPath, { id: "w-hot", title: "热态测试", grade: "standard" });
      const body1 =
        "沈砚推开铁门，风灯骤灭，铜铃在雨里剧烈晃动。他摸向腰间，半块残玉已冰冷发烫。\n\n【修为：5层】门外传来脚步声，三长两短。";
      const body2 =
        "细雨绵绵，清晨的薄雾笼罩着旧城路面。昨天沈砚推开铁门，风灯骤灭，铜铃在雨里剧烈晃动。\n\n【修为：3层】“你怎么回来了？”陈伯压低声音。";
      await commands.saveChapter(workPath, {
        chapterId: "ch-001",
        title: "第一章 雨夜",
        body: body1,
      });
      await commands.saveChapter(workPath, {
        chapterId: "ch-002",
        title: "第二章 返潮",
        body: body2,
      });

      const store = createBibleStore(lock, clock);
      const pendingItems = await store.propose(
        workPath,
        [
          {
            type: "hot_state.set",
            hotState: {
              asOfChapter: 2,
              storyClock: "初秋寅时",
              timeJumpWarning: "距离上章已过七日，严禁写昨天",
              freezeFrame: "旧城码头茶棚，三长两短的脚步声正逼近门外",
              presentCast: ["沈砚", "陈伯"],
              awayCast: ["白羽"],
              resourceLedger: [{ name: "残玉", value: "半块·发烫" }],
              recentHookCadence: ["雨夜门外暗语脚步声"],
              updatedAt: "2026-12-04T00:00:00Z",
            },
          },
          { type: "style.voice_sample", sample: "风灯骤灭，铜铃在雨里剧烈晃动。" },
          { type: "style.voice_sample", sample: "风灯骤灭，铜铃在雨里剧烈晃动。" },
          { type: "style.voice_sample", sample: "雨点斜打在旧木门上，发出低沉闷响。" },
          { type: "style.voice_sample", sample: "他没有回头，只把掌心的半枚铜钱攥得发白。" },
          { type: "style.voice_sample", sample: "茶棚外雾气漫过石阶，铁链声由远及近。" },
          { type: "style.voice_sample", sample: "陈伯吹熄油灯，黑暗瞬间吞没了整条长巷。" },
        ],
        { source: "ledger", at: "2026-12-04T00:00:00Z" },
      );
      await store.decideMany(
        workPath,
        pendingItems.map((p) => p.id),
        "accept",
      );
      const bible = await store.read(workPath);
      assert.equal(bible.hotState?.asOfChapter, 2);
      assert.equal(bible.hotState?.storyClock, "初秋寅时");
      assert.equal(bible.style.voiceSamples.length, 4, "品味样段自动去重并保留最近 4 条");
      assert.equal(bible.style.voiceSamples[0], "陈伯吹熄油灯，黑暗瞬间吞没了整条长巷。");

      const seamNoJump = inspectSeam({
        prevChapterId: "ch-001",
        currChapterId: "ch-002",
        prevBody: body1,
        currBody: body2,
      });
      assert.equal(seamNoJump.prevChapterId, "ch-001");
      assert.ok(seamNoJump.issues.some((i) => i.kind === "weather_opener"));
      assert.ok(seamNoJump.issues.some((i) => i.kind === "micro_rewind"));

      const seamWithJump = inspectSeam({
        prevChapterId: "ch-001",
        currChapterId: "ch-002",
        prevBody: body1,
        currBody: body2,
        timeJumpWarning: bible.hotState?.timeJumpWarning,
      });
      assert.ok(seamWithJump.issues.some((i) => i.kind === "time_jump_yesterday"));
      assert.equal(
        seamWithJump.issues.some((i) => i.kind === "weather_opener"),
        false,
      );

      const panels = tracePanels([
        { chapterId: "ch-001", position: 1, body: body1 },
        { chapterId: "ch-002", position: 2, body: body2 },
      ]);
      assert.equal(panels.totalPanels, 2);
      assert.equal(panels.monotonicAlerts.length, 1);
      assert.equal(panels.monotonicAlerts[0].key, "修为");

      const styleCmp = compareStyleProfile([body1], [body2]);
      assert.equal(typeof styleCmp.recent.dialogueRatio, "number");
      assert.ok(styleCmp.note.includes("X 光片"));

      const refsOk = auditBookRefs({ maxChapterPosition: 2, bible, volumes: [], outlines: [] });
      assert.equal(refsOk.ok, true);
      const refsOverflow = auditBookRefs({
        maxChapterPosition: 1,
        bible,
        volumes: [],
        outlines: [],
      });
      assert.equal(refsOverflow.ok, false);
      assert.ok(refsOverflow.issues.some((i) => i.source === "hot_state"));

      // 单一真源 Schema 与时间片不变量回归
      const { BIBLE_OP_TYPES } = await importTs("packages/fanqie/src/schemas.ts");
      assert.equal(BIBLE_OP_TYPES.has("hot_state.set"), true);
      assert.equal(BIBLE_OP_TYPES.has("style.voice_sample"), true);
      const { parseCommandInput } = await importTs("packages/workbench/src/contract/index.ts");
      const parsedPlan = parseCommandInput("fanqie.plan.save", {
        work: workPath,
        volumes: [
          {
            volume: 1,
            title: "第一卷",
            summary: "开篇卷",
            startChapter: 1,
            endChapter: 30,
            acts: [
              {
                id: "act-1",
                title: "第一幕",
                startChapter: 1,
                endChapter: 10,
                goal: "揭开封条",
                hookTrigger: "铁匣响铃",
                antagonistAgenda: "县衙灭口",
                focalMinorCast: "陈伯",
                stateLockIn: "身负残玉",
                stateLockOut: "逃出旧城",
                acceptedAt: "2026-12-04T00:00:00Z",
              },
            ],
          },
        ],
      });
      const savedAct = parsedPlan.volumes?.[0]?.acts?.[0];
      assert.equal(savedAct?.hookTrigger, "铁匣响铃");
      assert.equal(savedAct?.antagonistAgenda, "县衙灭口");
      assert.equal(savedAct?.focalMinorCast, "陈伯");
      assert.equal(savedAct?.stateLockIn, "身负残玉");
      assert.equal(savedAct?.stateLockOut, "逃出旧城");
      assert.equal(savedAct?.acceptedAt, "2026-12-04T00:00:00Z");

      // 时间片过滤 & BibleStore.replace 清理旧 hot-state.json
      const { hotStateAsOf, seamTimeJumpWarning } = await importTs(
        "packages/fanqie/src/bible/index.ts",
      );
      assert.equal(hotStateAsOf(bible, 1), undefined);
      assert.equal(hotStateAsOf(bible, 2)?.storyClock, "初秋寅时");
      assert.equal(seamTimeJumpWarning(bible, 1), undefined);
      assert.ok(seamTimeJumpWarning(bible, 2)?.includes("严禁写昨天"));
      await store.replace(workPath, { ...bible, hotState: undefined }, { reason: "clear-hot" });
      const afterClear = await store.read(workPath);
      assert.equal(afterClear.hotState, undefined);
    });
  });

  it("V4.2：自然呼吸意图门禁、四层信息墙、被动不变量、60 行热态账健康与生命周期脉搏", async () => {
    const { parseCommandInput } = await importTs("packages/workbench/src/contract/index.ts");
    const parsedPlan = parseCommandInput("fanqie.plan.save", {
      work: "/tmp/book",
      outlines: [
        {
          position: 1,
          title: "断章短钩",
          synopsis: "门外急叩留悬念",
          conflict: "门外封锁与隐匿身份",
          hook: "铜铃三响",
          rhythmIntent: "short_cliff",
        },
        {
          position: 2,
          title: "大高潮收束",
          synopsis: "火柱破炉公开反杀",
          conflict: "三锤断煞对赌炉契",
          hook: "新主立威",
          rhythmIntent: "climax",
        },
      ],
    });
    assert.equal(parsedPlan.outlines?.[0]?.rhythmIntent, "short_cliff");
    assert.equal(parsedPlan.outlines?.[1]?.rhythmIntent, "climax");

    // 自然呼吸窗口：short_cliff 容忍 800 字断章，climax 容忍 6000 字长章，steady 维持 0.45x-2.0x
    const shortBody = "他猛地攥住门把，铁门外传来三声沉重的叩击。".repeat(42);
    assert.equal(
      gateDraft(
        { title: "第一章 断章", body: shortBody },
        { targetWords: 2500, rhythmIntent: "short_cliff" },
      ).passed,
      true,
    );
    assert.equal(
      gateDraft(
        { title: "第一章 断章", body: shortBody },
        { targetWords: 2500, rhythmIntent: "steady" },
      ).passed,
      false,
    );
    const climaxBody = "刀光劈开雨幕，人群瞬间散开，铁炉里的火柱冲天而起。".repeat(250);
    assert.equal(
      gateDraft(
        { title: "第二章 破炉", body: climaxBody },
        { targetWords: 2500, rhythmIntent: "climax" },
      ).passed,
      true,
    );
    assert.equal(
      gateDraft(
        { title: "第二章 破炉", body: climaxBody },
        { targetWords: 2500, rhythmIntent: "steady" },
      ).passed,
      false,
    );

    // 被动不变量声明 + 四层信息边界 + 原生品味样段硬锁
    const prov = { source: "author", at: "2026-12-04T00:00:00Z" };
    const hero = {
      id: "e-hero",
      kind: "character",
      name: "许长顺",
      aliases: [],
      summary: "老厨师长",
      locked: ["左手虎口有烫疤"],
      provenance: prov,
    };
    const bible = {
      ...emptyBible(),
      entities: [hero],
      knowledge: [
        {
          id: "k-blue-paint",
          fact: "扶栏蓝漆是下午两点刚刷的",
          holder: "e-hero",
          level: "已知",
          since: 1,
          readerSeen: true,
          provableEvidence: "断扣棉线缝里蹭着未干蓝漆",
        },
      ],
      style: {
        contract: "市井手艺流",
        rules: [],
        voiceSamples: [
          "啪的一声，一张A4纸拍在后厨案板上，压着一沓新得发脆的百元钞票。",
          "梁启明没拿手机，抄起白瓷汤匙把勺背往狮子头上一按，丸子弹了起来。",
        ],
      },
    };
    const draftPacket = buildChapterContext({
      chapterId: "ch-002",
      position: 2,
      purpose: "draft",
      rhythmIntent: "short_cliff",
      outlineText: "第二章：松鹤厅验货",
      bible,
      view: {
        position: 2,
        entities: bible.entities,
        states: [],
        threads: [],
        knowledge: bible.knowledge,
      },
      hits: [{ entity: hero, count: 1, firstIndex: 0, matchedTerm: "许长顺" }],
      recentSummaries: [],
      previousTextMode: { kind: "tail", chars: 800 },
      budget: 2400,
    });
    const renderedDraft = renderContextPacket(draftPacket);
    const allText = `${renderedDraft.system}\n${renderedDraft.user}`;
    assert.match(allText, /被动不变量/);
    assert.match(allText, /读者已见/);
    assert.match(allText, /断扣棉线缝里蹭着未干蓝漆/);
    assert.match(allText, /原生品味样段已锁定/);
    assert.match(allText, /短切悬停/);

    // 浏览器安全入口 @zhizhang/fanqie/studio：热态账 60 行健康 + 生命周期脉搏
    const studio = await importTs("packages/fanqie/src/studio.ts");
    assert.equal(studio.parsePublishedPosition("ch-012"), 12);
    assert.equal(studio.parsePublishedPosition("第 8 章"), 8);
    assert.equal(studio.RHYTHM_INTENTS.length, 4);

    const bloatedHot = {
      asOfChapter: 5,
      storyClock: "初秋夜",
      freezeFrame: "雨停了",
      presentCast: Array.from({ length: 16 }, (_, i) => `人物${i}`),
      awayCast: Array.from({ length: 16 }, (_, i) => `留守${i}`),
      resourceLedger: Array.from({ length: 26 }, (_, i) => `面板${i}: 100`),
      recentHookCadence: ["线1", "线2", "线3"],
      updatedAt: "2026-12-04T00:00:00Z",
    };
    const health = studio.assessHotStateHealth(bloatedHot, 10);
    assert.equal(health.present, true);
    assert.equal(health.needsSettlement, true);
    assert.equal(health.staleChapters, 5);
    assert.ok(health.estimatedLines > 60);

    const takeoverPulse = studio.computeWorkLifecyclePulse({
      chapters: Array.from({ length: 18 }, (_, i) => ({
        id: `ch-${String(i + 1).padStart(3, "0")}`,
        position: i + 1,
        wordCount: 2200,
        status: "draft",
      })),
      voiceSamplesCount: 0,
      hotState: undefined,
      volumesCount: 0,
    });
    assert.equal(takeoverPulse.stage, "takeover_pending");
    assert.ok(takeoverPulse.reminders.some((r) => r.kind === "takeover"));

    const serialPulse = studio.computeWorkLifecyclePulse({
      chapters: Array.from({ length: 30 }, (_, i) => ({
        id: `ch-${String(i + 1).padStart(3, "0")}`,
        position: i + 1,
        wordCount: 2800,
        status: i < 20 ? "final" : "draft",
      })),
      publishedThrough: "ch-010",
      dailyTargetChars: 4000,
      voiceSamplesCount: 2,
      hotState: bloatedHot,
      volumesCount: 1,
    });
    assert.equal(serialPulse.stage, "serializing");
    assert.equal(serialPulse.publishedPosition, 10);
    // 统一口径：存稿仅统计 publishedThrough 之后连续的 final 定稿（10 章 × 2800 / 4000 = 7 天）
    assert.equal(serialPulse.bufferChapters, 10);
    assert.equal(serialPulse.runwayDays, 7);
    assert.ok(serialPulse.reminders.some((r) => r.kind === "settlement"));
    assert.ok(serialPulse.reminders.some((r) => r.kind === "milestone_chapters"));

    // 删除旧幕后，新增无 ID 幕按最大序号 + 1 生成且不撞车
    const volsWithGap = normalizeVolumes([
      {
        volume: 1,
        title: "第一卷",
        summary: "主线",
        startChapter: 1,
        endChapter: 30,
        acts: [
          { id: "v1-a2", title: "保留二幕", goal: "g2", startChapter: 1, endChapter: 15 },
          { title: "补建新幕", goal: "g3", startChapter: 16, endChapter: 30 },
        ],
      },
    ]);
    assert.deepEqual(
      volsWithGap[0].acts.map((a) => a.id),
      ["v1-a2", "v1-a3"],
    );

    const wordMilestonePulse = studio.computeWorkLifecyclePulse({
      chapters: Array.from({ length: 12 }, (_, i) => ({
        id: `ch-${String(i + 1).padStart(3, "0")}`,
        position: i + 1,
        wordCount: 2500,
        status: "final",
      })),
      voiceSamplesCount: 2,
      volumesCount: 1,
    });
    assert.ok(wordMilestonePulse.reminders.some((r) => r.kind === "milestone_words"));

    // 出稿扫雷与番茄纯文本一键复制格式化
    const scanRes = studio.scanForbiddenWords(
      '这里有待补充的段落，以及自定敏感词"暗号"。',
      ["暗号"],
      true,
    );
    assert.equal(scanRes.totalHits, 2);
    const cleanedCopy = studio.formatForPlatformCopy('## 小节\n\n**加粗**第一段。\n\n"第二段"。', {
      indent: true,
      stripMarkdown: true,
      normalizeQuotes: true,
    });
    assert.equal(
      cleanedCopy,
      "\u3000\u3000小节\n\n\u3000\u3000加粗第一段。\n\n\u3000\u3000“第二段”。",
    );
  });

  it("v5.1：v4→v5 设定集在只读模式下仅内存合并零落盘，且并发迁移不丢数据", async () => {
    await withTempDir("zz-bible-v5-race-", async (dir) => {
      const workPath = path.join(dir, "w-legacy");
      const bibleDir = path.join(workPath, "bible");
      await fs.mkdir(bibleDir, { recursive: true });
      await fs.writeFile(
        path.join(bibleDir, "entities.json"),
        JSON.stringify([
          {
            id: "char-lin",
            kind: "character",
            name: "林川",
            aliases: ["阿川"],
            summary: "主角",
            locked: ["出身码头"],
            provenance: { source: "author", at: "2026-01-01T00:00:00Z" },
          },
        ]),
        "utf8",
      );
      await fs.writeFile(
        path.join(bibleDir, "threads.json"),
        JSON.stringify([
          {
            id: "th-jade",
            title: "旧玉佩之谜",
            kind: "mystery",
            opened: 1,
            beats: [],
            status: "open",
          },
        ]),
        "utf8",
      );

      const store = createBibleStore();
      // 1. readonly 模式：内存完整合并，不写 bible.json，不移动旧文件
      const ro = await store.read(workPath, { readonly: true });
      assert.equal(ro.entities.length, 1);
      assert.equal(ro.threads.length, 1);
      assert.equal(
        await fs.access(path.join(bibleDir, "bible.json")).then(
          () => true,
          () => false,
        ),
        false,
      );
      assert.equal(
        await fs.access(path.join(bibleDir, "entities.json")).then(
          () => true,
          () => false,
        ),
        true,
      );

      // 2. 并发读触发单飞 + 锁内复查迁移，所有调用方都拿到完整设定集
      const results = await Promise.all([
        store.read(workPath),
        store.read(workPath),
        store.read(workPath),
        store.read(workPath),
      ]);
      for (const b of results) {
        assert.equal(b.entities.length, 1);
        assert.equal(b.entities[0].name, "林川");
        assert.equal(b.threads.length, 1);
        assert.equal(b.threads[0].title, "旧玉佩之谜");
      }
      assert.equal(
        await fs.access(path.join(bibleDir, "bible.json")).then(
          () => true,
          () => false,
        ),
        true,
      );
      assert.equal(
        await fs.access(path.join(bibleDir, ".legacy-v4", "entities.json")).then(
          () => true,
          () => false,
        ),
        true,
      );
    });
  });
});
