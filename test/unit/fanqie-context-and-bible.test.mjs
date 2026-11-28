import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFakeClock } from "../support/clock.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { renderContextPacket } = await importTs("packages/core/src/pipeline/index.ts");
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { createBibleStore } = await importTs("packages/fanqie/src/bible/index.ts");
const { detectOpConflict } = await importTs("packages/fanqie/src/bible/audit.ts");
const {
  buildChapterContext,
  buildChapterContextWithDiagnostics,
  extractMatchExcerpt,
  retrieveEarlyChapters,
} = await importTs("packages/fanqie/src/context/index.ts");
const { normalizeVolumes, resolveChapterPlan } = await importTs(
  "packages/fanqie/src/domain/plan.ts",
);

test("context packet renders L5 retrieval and L6 reference blocks alongside L0-L4 chapter context", () => {
  const bible = {
    entities: [],
    states: [],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };
  const packet = buildChapterContext({
    chapterId: "ch-20",
    position: 20,
    outlineText: "主角重返旧城。",
    previousSummary: "上一章离开山谷。",
    previousBody: "夜色沉了下来。",
    bible,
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

test("buildChapterContext natively assembles L5 retrieval and L6 reference blocks when enabled", () => {
  const bible = {
    entities: [],
    states: [],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };
  const packet = buildChapterContext({
    chapterId: "ch-20",
    position: 20,
    outlineText: "主角重返旧城寻找暗门。",
    previousSummary: "上一章离开山谷。",
    previousBody: "夜色沉了下来。",
    bible,
    view: { position: 20, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [{ position: 19, summary: "第19章摘要" }],
    earlyChapters: [
      { chapter: "ch-3", position: 3, summary: "旧城暗门线索初现", body: "旧城北墙下有一道暗门。" },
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
  assert.ok(suffixLayers.includes(5), "Expected L5 retrieval block in dynamic suffix");
  assert.ok(prefixLayers.includes(6), "Expected L6 macro/plan block in static prefix");
  const rendered = renderContextPacket(packet);
  assert.ok(rendered.user.includes("旧城"));
  assert.ok(rendered.system.includes("参考机制，不复制"));
});

test("buildChapterContext 严格遵循预算上限并把超预算的可选块记录到 omitted", () => {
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
    knowledge: [],
    chapters: [],
    style: { contract: "克制凝练", rules: [], voiceSamples: [] },
    pending: [],
  };

  const packet = buildChapterContext({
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
      knowledge: bible.knowledge,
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
    bookPlan: {
      title: "云海闻铃",
      coreConflict: "镇妖失衡与旧案掩盖".repeat(8),
    },
    budget: 260,
    previousTextMode: { kind: "full", maxChars: 2000 },
  });

  assert.ok(packet.estimate <= 260, `预期 estimate <= 260，实际 ${packet.estimate}`);
  assert.ok(packet.omitted.length > 0, "超预算的可选块应进入 omitted 列表");
  assert.ok(
    packet.suffix.some((b) => b.source.kind === "outline"),
    "本章细纲应保留在 suffix 中",
  );
});

test("buildChapterContext trims L2/L4 per item under tight budget and reports included cards", () => {
  const bible = {
    entities: [],
    states: [],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };
  const includedIds = [];
  const packet = buildChapterContext({
    chapterId: "C010",
    position: 10,
    outlineText: "主角闯入藏经阁。",
    previousSummary: "第9章抵达山门。",
    previousBody: "夜风吹动檐铃。",
    bible,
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

  const rendered = renderContextPacket(packet);
  assert.ok(rendered.user.includes("最新前章摘要"), "应优先保留最近一章摘要");
  assert.deepEqual(includedIds, ["craft-1"], "应只记录真正注入上下文的技法卡 ID");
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

  const hits1 = retrieveEarlyChapters("寻找玄铁令牌", [docV1], 3);
  assert.equal(hits1.length, 0);
  const hits2 = retrieveEarlyChapters("寻找玄铁令牌", [docV2], 3);
  assert.equal(hits2.length, 1);
  assert.equal(hits2[0].doc.chapter, "C003");
});

test("bible audit reports due_unpaid and forgotten_thread findings", () => {
  const store = createBibleStore(createLockService());
  const bible = {
    entities: [],
    states: [
      {
        id: "st-1",
        entity: "hero",
        field: "位置",
        value: "京城",
        since: 1,
        until: 10,
        mode: "replace",
        status: "confirmed",
        provenance: { source: "author", at: "2026-11-14T00:00:00Z" },
      },
      {
        id: "st-2",
        entity: "hero",
        field: "位置",
        value: "江南",
        since: 5,
        mode: "replace",
        status: "confirmed",
        provenance: { source: "author", at: "2026-11-14T00:00:00Z" },
      },
    ],
    threads: [
      {
        id: "th-due",
        title: "玉佩身世",
        kind: "mystery",
        opened: 1,
        plannedPayoff: 10,
        beats: [{ chapter: 1, kind: "plant", note: "初见玉佩" }],
        status: "open",
      },
      {
        id: "th-old",
        title: "断剑来历",
        kind: "foreshadow",
        opened: 2,
        beats: [{ chapter: 2, kind: "plant", note: "拾得断剑" }],
        status: "open",
      },
    ],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };

  const findings = store.audit(bible, 15);
  assert.ok(findings.some((f) => f.kind === "due_unpaid" && f.refId === "th-due"));
  assert.ok(findings.some((f) => f.kind === "forgotten_thread" && f.refId === "th-old"));
});

test("bible audit detects overlapping state_conflict entries", () => {
  const store = createBibleStore(createLockService());
  const bible = {
    entities: [],
    states: [
      {
        id: "st-1",
        entity: "hero",
        field: "位置",
        value: "京城",
        since: 1,
        until: 10,
        mode: "replace",
        status: "confirmed",
        provenance: { source: "author", at: "2026-11-14T00:00:00Z" },
      },
      {
        id: "st-2",
        entity: "hero",
        field: "位置",
        value: "江南",
        since: 5,
        mode: "replace",
        status: "confirmed",
        provenance: { source: "author", at: "2026-11-14T00:00:00Z" },
      },
    ],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };

  const findings = store.audit(bible, 15);
  assert.ok(
    findings.some((f) => f.kind === "state_conflict"),
    "Expected state_conflict finding",
  );
});

test("BibleStore 索引化审计检出遗忘伏笔、超期爽点、认知越界与状态冲突，并在写入后自动失效读缓存", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-bible-audit-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const store = createBibleStore(lock, clock);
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
          row: {
            id: "k-1",
            fact: "密信藏在城隍庙",
            holder: "e-1",
            level: "不知",
            since: 3,
          },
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
      await store.decide(dir, p.id, "accept");
    }

    const firstRead = await store.read(dir);
    assert.equal(firstRead.entities.length, 1);

    const issues = store.audit(firstRead, 12);
    const kinds = new Set(issues.map((i) => i.kind));
    assert.ok(kinds.has("due_unpaid"), "应检出超期未兑现伏笔");
    assert.ok(kinds.has("forgotten_thread"), "应检出跨 10 章未推进伏笔");
    assert.ok(kinds.has("knowledge_leak"), "应检出角色认知越界");
    assert.ok(kinds.has("state_conflict"), "应检出同时间段状态冲突");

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
    const secondRead = await store.read(dir);
    assert.equal(secondRead.entities.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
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
  assert.equal(volumes[0].acts.length, 2);
  assert.equal(volumes[0].acts[0].id, "v1-a1");
  assert.equal(volumes[0].acts[0].startChapter, 1);
  assert.equal(volumes[0].acts[0].endChapter, 10);
  assert.equal(volumes[0].acts[1].startChapter, 11);
  assert.equal(volumes[0].acts[1].endChapter, 20);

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
  assert.equal(fromBook.volume?.volume, 1);
  assert.equal(fromBook.act?.id, "v1-a1");
  assert.deepEqual(fromBook.actProgress, { index: 1, total: 10 });
  assert.ok(fromBook.outlineText.includes("沈砚初至古井发现异常封条"));
  assert.deepEqual(fromBook.involvedEntities, ["沈砚", "青崖古井"]);
  assert.deepEqual(fromBook.payoffThreads, ["封条旧案"]);
  assert.equal(fromBook.nextChapter?.position, 2);
  assert.equal(fromBook.nextChapter?.title, "失踪证人");

  const overridden = resolveChapterPlan({
    position: 1,
    volumes,
    outlines,
    chapterOverride: "作者手写自定义细纲：改写为白昼开局。",
  });
  assert.equal(overridden.outlineSource, "chapter-override");
  assert.ok(overridden.outlineText.includes("白昼开局"));
  assert.equal(overridden.nextChapter?.position, 2);
});

test("双层记忆：asOf 去重状态与知情、按章过滤 rollups、1 跳关联扩展与铁律强锁冲突拦截", () => {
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
        title: "第一幕 铜铃初鸣",
        startChapter: 1,
        endChapter: 5,
        summary: "沈砚查清封条系伪造。",
        keyTurns: ["封条造假曝光"],
        openThreads: ["师父去向"],
        provenance: prov,
      },
      {
        id: "r2",
        scope: "act",
        volume: 1,
        title: "第二幕 钟楼对峙",
        startChapter: 6,
        endChapter: 12,
        summary: "未到章节的远期摘要不应泄漏。",
        keyTurns: [],
        openThreads: [],
        provenance: prov,
      },
    ],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
  };

  const viewAt8 = store.asOf(bible, 8);
  assert.equal(viewAt8.states.length, 1, "replace 状态在 asOf 视图中应收敛到最新一条");
  assert.equal(viewAt8.states[0].value, "州府大牢");
  assert.equal(viewAt8.knowledge.length, 1, "同 holder+fact 认知应去重到最新一条");
  assert.equal(viewAt8.knowledge[0].level, "知情");
  assert.equal(viewAt8.rollups?.length, 1, "rollups 仅应包含 endChapter < position 的历史幕");
  assert.equal(viewAt8.rollups?.[0].id, "r1");

  const directHits = store.match(viewAt8, ["沈砚推开牢门"]);
  assert.equal(directHits.length, 1);
  const expanded = store.expandRelated(viewAt8, directHits, 4);
  assert.equal(expanded.length, 2, "1 跳关联应自动拉取 Entity.related 中的陆玄");
  assert.equal(expanded[1].entity.id, "e-mentor");
  assert.equal(expanded[1].related, true);

  const dropLockConflict = detectOpConflict(bible, {
    type: "entity.upsert",
    entity: { ...hero, locked: ["右手持青铜铃"] },
  });
  assert.equal(dropLockConflict, "lock:e-hero", "删改已有铁律必须触发 lock 冲突");

  const negateLockConflict = detectOpConflict(bible, {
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
  });
  assert.equal(negateLockConflict, "lock:e-hero", "否定已有铁律的状态变更必须触发 lock 冲突");
});

test("上下文引擎：动静分层缓存、L1 42%配额防饿死、远到近排序与关键词窗口摘录", () => {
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
        keyTurns: ["封条造假"],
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
  assert.ok(rendered.system.includes("一日最多鸣响三次"), "静态前缀必须强锁全局铁律");
  assert.ok(rendered.system.includes("雨打窗棂，铜铃低鸣一声"), "静态前缀必须注入文风样段");
  assert.ok(rendered.system.includes("查明古井封条造假"), "静态前缀应注入历史阶段摘要 rollup");

  assert.equal(packet.suffix.at(-1)?.id, "l0-task", "本章核心任务 l0-task 必须置于动态区最末尾");
  assert.ok(rendered.user.includes("下章衔接预览"), "动态区应注入下章边界预告");
  assert.ok(rendered.user.includes("黎明搜捕"));
  assert.ok(rendered.user.includes("秘档在钟楼"), "L1 配额上限应防止超长前章正文饿死 L3 知情边界");
  assert.ok(rendered.user.includes("左袖藏铜匙"), "L1 配额上限应保留 L2 命中实体与铁律");
  assert.ok(diagnostics.prefixTokens > 0 && diagnostics.suffixTokens > 0);

  const longDoc = `${"无关铺垫段落。".repeat(80)}沈砚在城隍庙石碑后发现了半枚玄铁铜匙，上面刻着州府密文。${"后续描写。".repeat(80)}`;
  const excerpt = extractMatchExcerpt(longDoc, "城隍庙 玄铁铜匙", 120);
  assert.ok(excerpt.includes("玄铁铜匙"), "关键词窗口摘录应精准截取命中片段");
});
