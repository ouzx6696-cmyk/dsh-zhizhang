import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { renderContextPacket } from "@zhizhang/core/agent";
import { createLockService } from "@zhizhang/core/lock";
import { fanqieModule } from "../../../packages/fanqie/src/index.js";
import { createBibleStore } from "../../../packages/fanqie/src/bible/index.js";
import { detectOpConflict } from "../../../packages/fanqie/src/bible/audit.js";
import {
  applyBibleOp,
  asOfBible,
  matchBibleEntities,
} from "../../../packages/fanqie/src/bible/view.js";
import {
  buildChapterContext,
  buildChapterContextWithDiagnostics,
  detectAiCollapsedCastNames,
  extractMatchExcerpt,
  extractMeaningfulTail,
  lintL0NativeSamples,
  retrieveEarlyChapters,
} from "../../../packages/fanqie/src/context/index.js";
import { loadEarlyChaptersForContext } from "../../../packages/fanqie/src/context/early-retrieval.js";
import { resolveWorkPace } from "../../../packages/fanqie/src/context/pace-resolve.js";
import { retrieveEarlyChaptersWithIdf } from "../../../packages/fanqie/src/context/retrieval.js";
import { serializeChapterMarkdown } from "../../../packages/fanqie/src/domain/chapter.js";
import {
  filterLocatedIssues,
  gateDraft,
  resolvePreviousTextMode,
} from "../../../packages/fanqie/src/domain/draft-rules.js";
import { normalizeVolumes, resolveChapterPlan } from "../../../packages/fanqie/src/domain/plan.js";
import { createWork, updateWorkSettings } from "../../../packages/fanqie/src/commands/work.js";
import {
  RHYTHM_INTENTS,
  assessHotStateHealth,
  computeWorkLifecyclePulse,
  parsePublishedPosition,
} from "../../../packages/fanqie/src/studio.js";
import { computeSerialBuffer } from "../../../packages/fanqie/src/view/snapshot.js";
import {
  COMMAND_POLICY,
  parseCommandInput,
} from "../../../apps/desktop/src/shared/contract/index.js";
import { createFakeClock } from "../../support/clock.mjs";
import { closeAllPooledDbs, withTempDir } from "../../support/fixtures.mjs";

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

test("buildChapterContext natively assembles L5/L6 with IDF, L2>L6 priority, and WritingBrief", () => {
  const briefPacket = buildChapterContext({
    chapterId: "ch-002",
    position: 2,
    outlineText: "第二章细纲",
    previousBody: "第一章结尾。",
    bible: emptyBible(),
    view: { position: 2, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [],
    budget: 2000,
    previousTextMode: { kind: "full", maxChars: 2000 },
    brief: {
      goal: "让主角当众亮出账簿反杀",
      agreedBeats: ["先示弱引对手露底", "当堂摊开旧账簿"],
      mustKeepQuotes: ["这本账，我替你算了三年。"],
      avoidPatterns: ["不要用大段心理独白解释"],
    },
  });
  const taskBlock = briefPacket.suffix.find((b) => b.source.kind === "outline");
  assert.ok(taskBlock?.text.includes("写作任务单"));
  assert.ok(taskBlock?.text.includes("这本账，我替你算了三年。"));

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

  assert.ok(packet.suffix.map((b) => b.layer).includes(5));
  assert.ok(packet.prefix.map((b) => b.layer).includes(6));
  const rendered = renderContextPacket(packet);
  assert.ok(rendered.user.includes("旧城"));
  assert.ok(rendered.system.includes("参考机制，不复制"));

  const { idfMap: idf } = retrieveEarlyChaptersWithIdf("寻找玄铁令牌", [
    { chapter: "c1", position: 1, summary: "寻找", body: "只是寻常物件" },
    { chapter: "c2", position: 2, summary: "玄铁令牌", body: "一枚玄铁令牌" },
  ]);
  assert.ok(idf instanceof Map);
  assert.ok((idf.get("玄铁") ?? 0) >= (idf.get("寻找") ?? 0));

  // L2 craft vs L6 macro cards + tight budget
  const craftPacket = buildChapterContext({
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
  const craft = craftPacket.suffix.find((b) => b.id === "l2-craft");
  const macro = craftPacket.prefix.find((b) => b.id === "l6-macro-cards");
  assert.ok(craft && craft.layer === 2 && craft.text.includes("严禁照搬：原作人物名"));
  assert.ok(macro && macro.text.includes("双线悬疑卷结构"));

  // Tight budget prioritizes L2 entity, voiceAnchor, due threads & newest rollup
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
    hits: [{ entity: richEntities[70], count: 3, firstIndex: 0, matchedTerm: "顾清霜" }],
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
  const tightRendered = renderContextPacket(tightPacket);
  assert.ok(tightRendered.user.includes("顾清霜"));
  assert.ok(tightRendered.user.includes("声线：冷淡简短"));
  assert.ok(tightRendered.user.includes("到期核心旧账"));
  assert.ok(tightRendered.system.includes("近期幕"));
});

test("buildChapterContextWithDiagnostics respects tight budget, tracks included cards, and prioritizes static prefix", () => {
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

  // BM25 equal-length body invalidation & excerpt windowing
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
  assert.equal(retrieveEarlyChapters("寻找玄铁令牌", [docV1], 3).length, 0);
  assert.equal(retrieveEarlyChapters("寻找玄铁令牌", [docV2], 3)[0]?.doc.chapter, "C003");
  const longDoc = `${"无关铺垫段落。".repeat(80)}沈砚在城隍庙石碑后发现了半枚玄铁铜匙，上面刻着州府密文。${"后续描写。".repeat(80)}`;
  assert.ok(extractMatchExcerpt(longDoc, "城隍庙 玄铁铜匙", 120).includes("玄铁铜匙"));
});

test("三级纲要 normalizeVolumes、resolveChapterPlan 与单源时间片计划解析", () => {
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

  const parsedPlan = parseCommandInput("fanqie.plan.save", {
    work: "/tmp/book",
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
  const savedAct = parsedPlan.volumes?.[0]?.acts?.[0];
  assert.equal(savedAct?.hookTrigger, "铁匣响铃");
  assert.equal(savedAct?.stateLockOut, "逃出旧城");
  assert.equal(parsedPlan.outlines?.[0]?.rhythmIntent, "short_cliff");
  assert.equal(parsedPlan.outlines?.[1]?.rhythmIntent, "climax");
  assert.equal(COMMAND_POLICY["fanqie.chapter.review"].access, "write");
});

test("双层记忆：asOf 去重、rollups 过滤、铁律冲突拦截、别名/声线编辑与伏笔重开", () => {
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

  // 作者编辑与 ledger 合并语义 + thread 重开
  const b2 = emptyBible();
  const ledgerProv = { source: "ledger", chapter: 2, at: "2026-01-02T00:00:00Z" };
  applyBibleOp(b2, {
    type: "entity.upsert",
    entity: {
      id: "ent-a",
      kind: "character",
      name: "沈砚",
      aliases: ["砚哥", "旧称"],
      summary: "原摘要",
      voiceAnchor: "低声冷笑",
      locked: ["铁律一"],
      provenance: prov,
    },
  });
  applyBibleOp(b2, {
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
  assert.deepEqual(b2.entities[0].aliases, ["砚哥", "旧称", "沈大夫"]);
  assert.equal(b2.entities[0].voiceAnchor, "低声冷笑");

  applyBibleOp(b2, {
    type: "entity.upsert",
    entity: {
      id: "ent-a",
      kind: "character",
      name: "沈砚",
      aliases: ["沈大夫"],
      summary: "修订后摘要",
      locked: ["铁律一"],
      provenance: prov,
    },
  });
  assert.deepEqual(b2.entities[0].aliases, ["沈大夫"]);
  assert.equal(b2.entities[0].voiceAnchor, undefined);

  applyBibleOp(b2, {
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
  assert.equal(asOfBible(b2, 6).threads.length, 0);
  applyBibleOp(b2, {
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
  assert.equal(asOfBible(b2, 6).threads.length, 1);
  assert.equal(b2.threads[0].status, "open");
});

test("自然呼吸意图门禁、四层信息墙、被动不变量、60 行热态账健康与生命周期脉搏", () => {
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

  const omRes = filterLocatedIssues(
    [
      {
        kind: "continuity",
        quote: "",
        issue: "章纲要求回收旧玉佩线索，但本章未写及",
        fix: "补足",
        omission: true,
      },
      { kind: "reader", quote: "正文里根本不存在的一句话", issue: "假问题", fix: "删掉" },
    ],
    "林川推开门，屋内只有一盏油灯。",
  );
  assert.equal(omRes.value.length, 1);
  assert.equal(omRes.value[0].omission, true);
  assert.equal(omRes.notes.length, 1);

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
  const renderedDraft = renderContextPacket(
    buildChapterContext({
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
    }),
  );
  const allText = `${renderedDraft.system}\n${renderedDraft.user}`;
  assert.match(allText, /被动不变量/);
  assert.match(allText, /读者已见/);
  assert.match(allText, /断扣棉线缝里蹭着未干蓝漆/);
  assert.match(allText, /原生品味样段已锁定/);
  assert.match(allText, /短切悬停/);

  assert.equal(parsePublishedPosition("ch-012"), 12);
  assert.equal(parsePublishedPosition("第 8 章"), 8);
  assert.equal(RHYTHM_INTENTS.length, 4);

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
  const health = assessHotStateHealth(bloatedHot, 10);
  assert.equal(health.present, true);
  assert.equal(health.needsSettlement, true);
  assert.equal(health.staleChapters, 5);
  assert.ok(health.estimatedLines > 60);

  const takeoverPulse = computeWorkLifecyclePulse({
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

  const serialPulse = computeWorkLifecyclePulse({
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
  assert.equal(serialPulse.bufferChapters, 10);
  assert.equal(serialPulse.runwayDays, 7);
  assert.ok(serialPulse.reminders.some((r) => r.kind === "settlement"));
  assert.ok(serialPulse.reminders.some((r) => r.kind === "milestone_chapters"));
});

test("v5.6.0 L0-L4 单调装包：L2 幕正文渐进末段降级、noProse、L3 单字防误匹配、L0 旧书豁免与逾期伏笔", () => {
  // 1. L3 单字实体不触发子串误匹配，仅在独立分隔 token 时命中
  const prov = { source: "author", at: "2026-12-01T00:00:00Z" };
  const singleCharEnt = {
    id: "e-single",
    kind: "character",
    name: "林",
    aliases: ["白"],
    summary: "单字别名测试角色",
    locked: [],
    provenance: prov,
  };
  const normalEnt = {
    id: "e-normal",
    kind: "character",
    name: "沈砚",
    aliases: [],
    summary: "正常双字角色",
    locked: [],
    provenance: prov,
  };
  const viewForMatch = {
    position: 5,
    entities: [singleCharEnt, normalEnt],
    states: [],
    threads: [],
    knowledge: [],
  };
  const noFalseHits = matchBibleEntities(viewForMatch, ["沈砚穿过松林看见白雾散开"]);
  assert.deepEqual(
    noFalseHits.map((h) => h.entity.id),
    ["e-normal"],
  );
  const exactTokenHits = matchBibleEntities(viewForMatch, ["出场：沈砚、林"]);
  assert.deepEqual(exactTokenHits.map((h) => h.entity.id).sort(), ["e-normal", "e-single"]);

  // 2. extractMeaningfulTail 剥离分隔线与末尾作者话（PS / 求月票）
  const tailBody = [
    "前面是长段铺垫内容。",
    "沈砚将铜铃扣在案上，门外忽然响起三声轻叩。",
    "---",
    "PS：今天两更，求月票！",
  ].join("\n");
  const tail = extractMeaningfulTail(tailBody, 60);
  assert.ok(tail.includes("门外忽然响起三声轻叩"));
  assert.equal(tail.includes("求月票"), false);

  // 3. lintL0NativeSamples：新书报二阶词，旧书（isTakeover=true / published>=20）豁免二阶词；仍拦一阶/对称句
  const sampleWithSec2 = "他猛地推开门，骤然看见桌上那封信。";
  const newBookNotes = lintL0NativeSamples([sampleWithSec2], { isTakeover: false });
  assert.ok(newBookNotes.some((n) => n.includes("二阶套词")));
  const takeoverNotes = lintL0NativeSamples([sampleWithSec2], { isTakeover: true });
  assert.equal(
    takeoverNotes.some((n) => n.includes("二阶套词")),
    false,
  );
  const foSampleNotes = lintL0NativeSamples(["他指节发白，不是怕输，而是不甘。"], {
    isTakeover: true,
  });
  assert.equal(foSampleNotes.length, 2);

  // 4. detectAiCollapsedCastNames 支持 ignoreNames 与陆沉典故豁免
  const castCollapsed = detectAiCollapsedCastNames(
    [
      { ...normalEnt, id: "c1", name: "沈砚", aliases: ["林渊"] },
      { ...normalEnt, id: "c2", name: "神州陆沉" },
    ],
    ["苏清雪"],
    ["林渊"],
  );
  assert.deepEqual(castCollapsed, ["苏清雪", "沈砚"]);

  // 5. L0 voiceBaseline + L2 actChapters 紧预算渐进降级（幕首降为末段摘录，不拿旧纲覆盖事实）+ 逾期伏笔 + noProse
  const actChapters = [
    {
      chapterId: "ch-001",
      position: 1,
      title: "雨夜开端",
      body: `${"第一章大段铺垫描写雨水与青石街道细节。".repeat(35)}\n第一章真正结尾钩子：柜台下露出一枚带血铜铃。\nPS：求催更！`,
    },
    {
      chapterId: "ch-002",
      position: 2,
      title: "暗流渐起",
      body: `${"第二章继续推进账房查账的往来对话与动作。".repeat(35)}\n第二章结尾：门栓被铁钩轻轻拨开。`,
    },
  ];
  const bibleWithOverdue = {
    ...emptyBible(),
    threads: [
      {
        id: "th-late",
        title: "失踪船契",
        kind: "foreshadow",
        opened: 1,
        plannedPayoff: 2,
        beats: [{ chapter: 1, kind: "plant", note: "船契缺页" }],
        status: "open",
      },
    ],
  };
  const degradedPacket = buildChapterContext({
    chapterId: "ch-003",
    position: 3,
    outlineText: "第三章细纲：追查门栓铁钩来历。",
    actChapters,
    maxActHan: 600,
    voiceBaseline: {
      windowChapters: 10,
      avgParaHan: 38.5,
      ge80ParaPct: 4.2,
      dialogueParaPct: 48.0,
      bareDialoguePct: 22.0,
      exclPer1k: 2.1,
      structColloqPer1k: 52.0,
      summaryLine: "段均 38.5 字",
    },
    bible: bibleWithOverdue,
    view: {
      position: 3,
      entities: [],
      states: [],
      threads: bibleWithOverdue.threads,
      knowledge: [],
    },
    hits: [],
    recentSummaries: [],
    budget: 2600,
    previousTextMode: { kind: "tail", chars: 400 },
  });
  const degradedRendered = renderContextPacket(degradedPacket);
  assert.ok(degradedRendered.system.includes("声线基准（近10章实测）"));
  assert.ok(degradedRendered.user.includes("带血铜铃"));
  assert.equal(degradedRendered.user.includes("求催更"), false);
  assert.ok(
    `${degradedRendered.system}\n${degradedRendered.user}`.includes("失踪船契"),
    "应包含逾期伏笔提醒",
  );

  // noProse 清单模式：不拼入正文章节全文
  const noProsePacket = buildChapterContext({
    chapterId: "ch-003",
    position: 3,
    outlineText: "第三章细纲：仅清单核对。",
    actChapters,
    noProse: true,
    bible: emptyBible(),
    view: { position: 3, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [],
    budget: 2600,
    previousTextMode: { kind: "tail", chars: 400 },
  });
  assert.equal(renderContextPacket(noProsePacket).user.includes("第一章大段铺垫描写"), false);
});

test("resolveWorkPace 四级回退与 buildWorkAnchor 对齐，保留写作画像描述", async () => {
  await withTempDir("zz-fq-pace-", async (dir) => {
    const lock = createLockService(createFakeClock());
    const workPath = path.join(dir, "slow-fire");
    await createWork(workPath, { id: "slow-fire", title: "旧城慢火" }, lock);
    const planDir = path.join(workPath, "plan");
    await fs.mkdir(planDir, { recursive: true });

    // 4. 仅 card.genre -> inferPaceFromGenre
    await fs.writeFile(
      path.join(planDir, "card.json"),
      JSON.stringify({ genre: "都市日常" }),
      "utf8",
    );
    assert.equal(await resolveWorkPace(workPath), "slow");
    const anchorGenre = await fanqieModule.buildWorkAnchor(
      { mode: "fanqie", path: workPath },
      lock,
    );
    assert.match(anchorGenre, /节奏：慢燃/);

    // 3. 无 card.genre 时回退 plan/opening.json pace
    await fs.writeFile(path.join(planDir, "card.json"), JSON.stringify({}), "utf8");
    await fs.writeFile(
      path.join(planDir, "opening.json"),
      JSON.stringify({ pace: "layered" }),
      "utf8",
    );
    assert.equal(await resolveWorkPace(workPath), "layered");
    const anchorOpening = await fanqieModule.buildWorkAnchor(
      { mode: "fanqie", path: workPath },
      lock,
    );
    assert.match(anchorOpening, /节奏：叠档/);

    // 2. card.pace 优先于 opening.json 与 genre
    await fs.writeFile(
      path.join(planDir, "card.json"),
      JSON.stringify({ genre: "都市日常", pace: "steady" }),
      "utf8",
    );
    assert.equal(await resolveWorkPace(workPath), "steady");
    const anchorCard = await fanqieModule.buildWorkAnchor({ mode: "fanqie", path: workPath }, lock);
    assert.match(anchorCard, /节奏：稳推/);

    // 1. meta.writing.pace 最高优先级，且保留 describeWritingProfile 输出
    await updateWorkSettings(
      workPath,
      { writing: { pace: "fast", voice: "松弛白话", story: "成长经营" } },
      lock,
    );
    assert.equal(await resolveWorkPace(workPath), "fast");
    const anchorWriting = await fanqieModule.buildWorkAnchor(
      { mode: "fanqie", path: workPath },
      lock,
    );
    assert.match(anchorWriting, /节奏：快爽/);
    assert.match(anchorWriting, /松弛白话/);
  });
});

test("loadEarlyChaptersForContext 兼容导入章 ID (C001/C002) 且不被旧 bible.chapters 覆盖", async () => {
  await withTempDir("zz-fq-early-c-", async (dir) => {
    const lock = createLockService(createFakeClock());
    const workPath = path.join(dir, "imported-book");
    await createWork(workPath, { id: "imported-book", title: "导入旧书" }, lock);
    const chaptersDir = path.join(workPath, "chapters");
    await fs.mkdir(chaptersDir, { recursive: true });
    await fs.writeFile(
      path.join(chaptersDir, "C001.md"),
      serializeChapterMarkdown({
        meta: { id: "C001", title: "青铜暗钥初现", status: "final", revision: "r1" },
        body: "沈砚在旧城北墙缝隙里摸出半枚青铜暗钥，冷铁上刻着州府暗纹。",
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(chaptersDir, "C002.md"),
      serializeChapterMarkdown({
        meta: { id: "C002", title: "账房旧锁", status: "final", revision: "r2" },
        body: "账房密匣上的暗锁与那枚青铜暗钥齿口完全吻合。",
      }),
      "utf8",
    );

    const thread = {
      id: "th-key",
      title: "青铜暗钥",
      kind: "mystery",
      opened: 1,
      beats: [{ chapter: 2, kind: "plant", note: "齿口吻合" }],
      status: "open",
    };
    const bible = {
      ...emptyBible(),
      chapters: [{ chapter: "ch-001", position: 1, summary: "陈旧编号摘要", entities: [] }],
      threads: [thread],
    };
    const view = { position: 15, entities: [], states: [], threads: [thread], knowledge: [] };

    try {
      const docs = await loadEarlyChaptersForContext({
        workPath,
        position: 15,
        bible,
        view,
        hits: [],
        extraTerms: ["青铜暗钥"],
        outlineText: "沈砚追查青铜暗钥来源。",
      });
      assert.deepEqual(docs.map((d) => d.chapter).sort(), ["C001", "C002"]);
      assert.equal(docs.find((d) => d.chapter === "C001")?.position, 1);
      assert.equal(docs.find((d) => d.chapter === "C002")?.position, 2);

      // 当 existingRows 为空时，FTS 命中的 C001/C002 仍可经 chapterPositionFromId 解析序位
      const ftsOnlyDocs = await loadEarlyChaptersForContext({
        workPath,
        position: 15,
        bible: emptyBible(),
        view: { position: 15, entities: [], states: [], threads: [], knowledge: [] },
        hits: [],
        extraTerms: ["青铜暗钥"],
        outlineText: "追查青铜暗钥。",
        existingRows: [],
      });
      assert.ok(ftsOnlyDocs.some((d) => d.chapter === "C002" && d.position === 2));
    } finally {
      closeAllPooledDbs();
    }
  });
});
