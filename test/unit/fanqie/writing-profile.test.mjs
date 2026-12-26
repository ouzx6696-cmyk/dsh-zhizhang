import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WritingProfileFields } from "../../../apps/desktop/src/renderer/features/workspace/WritingProfileFields.js";
import { writingProfileValidationErrors } from "../../../apps/desktop/src/renderer/features/workspace/writing-profile-validation.js";
import {
  WritingProfileSchema,
  describeWritingProfile,
  mergeWritingProfile,
  FLAVOR_LABELS,
  FANQIE_TASKS,
  BookVolumeInputSchema,
  ChapterOutlineInputSchema,
} from "@zhizhang/fanqie/schemas";
import {
  normalizeVolumes,
  formatChapterOutlineItem,
  outlineItemToRecord,
} from "../../../packages/fanqie/src/domain/plan.js";
import { validateBible, serializeBibleDocument } from "../../../packages/fanqie/src/bible/io.js";
import { BibleOpSchema } from "../../../packages/fanqie/src/bible/schemas.js";
import { verifyNativeSamples } from "../../../packages/fanqie/src/bible/samples.js";
import { applyBibleOp, asOfBible, hotStateAsOf } from "../../../packages/fanqie/src/bible/view.js";

test("十项任务路由覆盖方法、流程与审改资料边界", () => {
  assert.deepEqual(Object.keys(FANQIE_TASKS), [
    "idea",
    "flavor",
    "plan",
    "scene",
    "opening",
    "write",
    "serial",
    "review",
    "revision",
    "library",
  ]);
  for (const task of Object.values(FANQIE_TASKS)) {
    assert.ok(task.requiredDocs.length > 0, `${task.id} 缺少必读资料`);
    assert.ok(task.stop.length > 0, `${task.id} 缺少停止条件`);
  }
  assert.ok(FANQIE_TASKS.review.requiredDocs.includes("surgery.md"));
  assert.ok(FANQIE_TASKS.write.requiredDocs.includes("prose.md"));
  assert.ok(!FANQIE_TASKS.write.requiredDocs.includes("surgery.md"));
  assert.ok(FANQIE_TASKS.serial.hostSteps?.includes("write"));
});

const old = { voice: "古意白描", pace: "slow", agreement: "只用人物看得见的细节" };
const profile = {
  ...old,
  carrier: "手机连载",
  register: "旧时市井白话",
  chapterLength: { min: 2000, max: 2700 },
  nameExemptions: ["方圆"],
  flavor: {
    gaze: "跟着卖伞人",
    warmth: "客气疏远",
    camera: "换场再切",
    dialogue: "直呼其名",
    exceptions: "梦里可以例外",
    anchor: "雨夜讨债",
    hardBans: ["扫码"],
    reviewTerms: ["搞定"],
    exemptions: ["木码"],
    strict: true,
  },
};

test("创作参数兼容旧书并校验区间，保留六维风味", () => {
  assert.deepEqual(WritingProfileSchema(old), old);
  assert.deepEqual(WritingProfileSchema(profile), profile);
  assert.deepEqual(WritingProfileSchema({ chapterLength: null }), { chapterLength: null });
  const text = describeWritingProfile(profile);
  for (const label of Object.values(FLAVOR_LABELS)) assert.ok(text.includes(label));
  assert.match(text, /2000–2700/);
  assert.throws(() => WritingProfileSchema({ chapterLength: { min: 2500, max: 2400 } }));
  assert.throws(() => WritingProfileSchema({ flavor: { hardBans: ["  "] } }));
});

test("局部写法更新深合并 flavor，并支持 null 清除目标章长", () => {
  const merged = mergeWritingProfile(profile, {
    flavor: { gaze: "改跟债主", hardBans: ["按钮"] },
    pace: "fast",
  });
  assert.equal(merged.pace, "fast");
  assert.equal(merged.voice, profile.voice);
  assert.deepEqual(merged.chapterLength, profile.chapterLength);
  assert.deepEqual(merged.flavor, {
    ...profile.flavor,
    gaze: "改跟债主",
    hardBans: ["按钮"],
  });

  const untouchedRange = mergeWritingProfile(profile, { voice: "松弛白话" });
  assert.deepEqual(untouchedRange.chapterLength, profile.chapterLength);

  const cleared = mergeWritingProfile(merged, { chapterLength: null });
  assert.ok(!("chapterLength" in cleared));
  assert.equal(cleared.flavor.gaze, "改跟债主");
});

test("风味编辑器可显示已保存值，禁用时所有输入只读", () => {
  const markup = renderToStaticMarkup(
    createElement(WritingProfileFields, {
      value: profile,
      onChange: () => {},
      disabled: true,
      open: true,
    }),
  );
  for (const key of Object.keys(FLAVOR_LABELS)) assert.ok(markup.includes(`writing-flavor-${key}`));
  assert.match(markup, /跟着卖伞人/);
  for (const [tag] of markup.matchAll(/<(?:input|textarea)\b[^>]*>/g))
    assert.ok(tag.includes("disabled"));
});

test("写法编辑器的章长与词表约束在客户端可见并可阻止保存", () => {
  assert.deepEqual(writingProfileValidationErrors(profile), []);
  assert.ok(
    writingProfileValidationErrors({ chapterLength: { min: 500, max: 20001 } }).some((error) =>
      error.includes("500–20000"),
    ),
  );
  assert.ok(
    writingProfileValidationErrors({ chapterLength: { min: 900, max: 600 } }).some((error) =>
      error.includes("下限不能高于上限"),
    ),
  );
  assert.ok(
    writingProfileValidationErrors({ flavor: { hardBans: ["长".repeat(81)] } }).some((error) =>
      error.includes("1–80"),
    ),
  );
  assert.ok(
    writingProfileValidationErrors({
      nameExemptions: Array.from({ length: 101 }, (_, index) => `名${index}`),
    }).some((error) => error.includes("最多 100 项")),
  );
  const markup = renderToStaticMarkup(
    createElement(WritingProfileFields, {
      value: { chapterLength: { min: 500, max: 0 } },
      onChange: () => {},
      open: true,
    }),
  );
  assert.match(markup, /writing-profile-errors/);
  assert.match(markup, /目标章长须填写/);
});

test("卷幕章输入、规范化和章纲文本保留规划约束", () => {
  const directions = {
    continuity: "接雨夜",
    pov: "卖伞人",
    revealLimit: "只见鞋印",
    prerequisites: ["泥点"],
    characters: ["方圆"],
    rules: ["雨夜不出门"],
    closing: "关门",
    volumeEnd: true,
  };
  const volume = BookVolumeInputSchema({
    volume: 1,
    startChapter: 1,
    endChapter: 3,
    title: "雨",
    summary: "三日",
    acts: [{ title: "伞", goal: "讨债", ...directions }],
    ...directions,
  });
  const [normalized] = normalizeVolumes([volume]);
  const outline = ChapterOutlineInputSchema({
    position: 3,
    title: "债",
    synopsis: "讨钱",
    conflict: "赖账",
    hook: "人不在",
    ...directions,
  });
  for (const [key, value] of Object.entries(directions))
    for (const item of [normalized, normalized.acts[0], outline])
      assert.deepEqual(item[key], value);
  assert.match(formatChapterOutlineItem(outline), /前置证据：泥点/);
  assert.equal(outlineItemToRecord(outline).卷末, "是");
});

test("样段核验要求章号、版本与原句一致，旧样段不推断来源", () => {
  const quote = "方圆摸了摸伞柄，掌心湿了一片。";
  const oldQuote = "伞骨断在他手里，掌心刺痛。";
  const bible = validateBible({ style: { contract: "", rules: [], voiceSamples: [oldQuote] } });
  const source = { chapter: 3, revision: "r1", context: "雨夜讨债" };
  applyBibleOp(bible, BibleOpSchema({ type: "style.voice_sample", sample: quote, source }));
  const { style } = validateBible(JSON.parse(serializeBibleDocument(bible)));
  const chapter = { position: 3, revision: "r1", text: oldQuote + quote };
  assert.deepEqual(verifyNativeSamples(style, [chapter]), {
    verified: [{ ...source, quote }],
    pending: [oldQuote],
  });
  for (const change of [{ position: 2 }, { revision: "r2" }, { text: oldQuote }]) {
    const result = verifyNativeSamples(style, [{ ...chapter, ...change }]);
    assert.equal(result.verified.length, 0);
    assert.ok(result.pending.includes(quote));
  }
});

test("设定集按适用章区和确认状态筛选，未揭底牌不污染原始记录", () => {
  const scope = {
    validFrom: 2,
    validUntil: 4,
    basis: "reported",
    sourceRevision: "v1",
    confirmation: "confirmed",
  };
  const provenance = { source: "author", at: "today" };
  const entity = {
    id: "a",
    kind: "character",
    name: "方圆",
    aliases: [],
    summary: "卖伞人",
    locked: [],
    provenance,
    role: "regular",
    hiddenCard: "债主",
    revealAt: 3,
    ...scope,
  };
  const fact = {
    id: "k",
    fact: "雨夜",
    holder: "a",
    level: "知情",
    since: 1,
    evidence: { chapter: 1, quote: "夜雨", located: true, basis: "witnessed", revision: "v1" },
    ...scope,
  };
  const bible = validateBible({
    entities: [entity, { ...entity, id: "b", revealAt: undefined }],
    knowledge: [
      fact,
      { ...fact, id: "k2", fact: "未定", confirmation: "pending" },
      { ...fact, id: "k3", fact: "已废", confirmation: "invalidated" },
    ],
    hotState: {
      ...scope,
      asOfChapter: 1,
      storyClock: "夜",
      freezeFrame: "雨",
      presentCast: [],
      awayCast: [],
      resourceLedger: [],
      recentHookCadence: [],
    },
  });
  assert.deepEqual(asOfBible(bible, 2).knowledge, [fact]);
  assert.equal(asOfBible(bible, 2).entities[0].hiddenCard, undefined);
  assert.equal(asOfBible(bible, 3).entities[0].hiddenCard, "债主");
  assert.equal(asOfBible(bible, 4).entities[1].hiddenCard, undefined);
  assert.equal(asOfBible(bible, 5).knowledge.length, 0);
  assert.deepEqual(bible.entities[0], entity);
  assert.equal(hotStateAsOf(bible, 1), undefined);
  assert.equal(hotStateAsOf(bible, 4).storyClock, "夜");
  assert.equal(hotStateAsOf(bible, 5), undefined);
});
