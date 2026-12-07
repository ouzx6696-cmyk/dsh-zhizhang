import assert from "node:assert/strict";
import test from "node:test";
import { toChineseChapterNumber } from "../../../packages/fanqie/src/commands/export-preflight.js";
import {
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  parseChineseNumber,
  splitLegacyChapters,
  splitLegacyChaptersDetailed,
} from "../../../packages/fanqie/src/commands/import.js";
import {
  BUILTIN_TECHNIQUE_SOURCE_ID,
  SYMPTOM_TECHNIQUE_INDEX,
  listBuiltinTechniqueCards,
  searchBuiltinTechniques,
} from "../../../packages/fanqie/src/domain/builtin-techniques.js";
import {
  auditBookRefs,
  compareStyleProfile,
  inspectSeam,
  tracePanels,
} from "../../../packages/fanqie/src/domain/diagnostics.js";
import {
  TechniqueCardSchema,
  auditTechniqueCards,
  scanSourceChapters,
  stratifiedSampleSource,
  verifyQuoteAgainstSource,
} from "../../../packages/fanqie/src/domain/dissect.js";
import { gateDraft } from "../../../packages/fanqie/src/domain/draft-rules.js";
import {
  formatInspectHintsForReview,
  inspectChapterText,
} from "../../../packages/fanqie/src/domain/inspect.js";
import { inferPaceFromGenre } from "../../../packages/fanqie/src/domain/pace.js";
import {
  alignParagraphs,
  alignSentences,
  splitSentences,
} from "../../../packages/fanqie/src/learning/diff.js";
import { formatForPlatformCopy, scanForbiddenWords } from "../../../packages/fanqie/src/studio.js";

test("旧书导入解析：中文数字（含 一零一/一百十）、BOM 解码、分章与断句对齐", () => {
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

  const before = ["第一段保持不变。", "这一段会被删掉。", "第三段结尾。"].join("\n\n");
  const after = [
    "第一段保持不变。",
    "新增的动作描写段落。",
    "“这是新增的对话。”",
    "第三段结尾。",
  ].join("\n\n");
  assert.deepEqual(
    alignParagraphs(before, after).map((h) => h.kind),
    ["expand", "dialogue", "delete"],
  );
});

test("拆书测绘、分层抽样与引文核验", () => {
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
  assert.ok(report.chunks[0].includes("第1章") && report.chunks.at(-1).includes("第14章"));

  const source = [
    "第一章 雾起青崖",
    "沈砚把最后一只铜铃挂上檐角时，街口那辆青布马车正好停在药铺门前。",
    "车里传出的声音不高，却压过了雨打芭蕉的碎响。",
  ].join("\n");
  assert.equal(verifyQuoteAgainstSource(source, "街口那辆青布马车正好停在药铺门前").sourceLine, 2);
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

test("正文机械质检、接缝/面板/风格指纹/参考溢出纯 TS 诊断与出稿格式化", () => {
  const hardBody = "林川走进大厅。\n\n<!-- TODO -->\n**加粗词** 令旁人停下。\n```\ncode\n```";
  const hardReport = inspectChapterText(hardBody, { pace: "fast" });
  assert.equal(hardReport.passed, false);
  const codes = new Set(hardReport.hardIssues.map((i) => i.code));
  assert.ok(
    codes.has("residue_html_comment") &&
      codes.has("residue_code_fence") &&
      codes.has("markdown_bold"),
  );

  const gated = gateDraft(
    { title: "第一章", body: hardBody.repeat(20) },
    { targetWords: 100, pace: "fast" },
  );
  assert.equal(gated.passed, false);
  assert.ok(gated.hits.some((h) => h.includes("裸露Markdown粗体")));
  assert.ok(gated.metrics && gated.metrics.hanCount > 0);

  const quoteOnly = `“要知道，两人并不知道的事多着呢。”他把茶盏搁回桌面。`.repeat(60);
  const quoteReport = inspectChapterText(quoteOnly, { pace: "fast" });
  assert.equal(quoteReport.passed, true);
  assert.equal(
    quoteReport.softHints.some((h) => h.code === "omniscient_cue"),
    false,
  );

  const softBody =
    "林川低头看表？。两人并不知道，窗外站着老周。\n\n" +
    "雨落在青石板上，水汽顺着门槛漫进前堂。".repeat(120);
  const softReport = inspectChapterText(softBody, { pace: "fast" });
  const softCodes = new Set(softReport.softHints.map((h) => h.code));
  assert.ok(
    softCodes.has("broken_punct") &&
      softCodes.has("omniscient_cue") &&
      softCodes.has("flat_long_chapter") &&
      softCodes.has("low_dialogue_fast_pace"),
  );
  assert.ok(formatInspectHintsForReview(softReport).includes("严禁做全局正则盲替"));

  const quotePunct = inspectChapterText(
    "他问道：“真是这样？。”她冷笑：“别急！。”" + "茶凉了，她把杯盏放回木桌。".repeat(30),
    { pace: "fast" },
  );
  assert.equal(
    quotePunct.softHints.some((h) => h.code === "broken_punct"),
    true,
  );
  assert.equal(
    gateDraft(
      { title: "第一章", body: "这里有个 xxx 占位。".repeat(20) },
      { targetWords: 100, pace: "fast" },
    ).passed,
    false,
  );
  assert.equal(
    gateDraft(
      { title: "第一章", body: "桌上放着一封待写的信，账目尚待完善，她慢慢研墨。".repeat(15) },
      { targetWords: 350, pace: "fast" },
    ).passed,
    true,
  );

  // 接缝/面板/风格指纹/溢出引用纯 TS 诊断
  const body1 = "沈砚推开铁门，风灯骤灭，铜铃在雨里剧烈晃动。\n\n【修为：5层】门外传来脚步声。";
  const body2 =
    "细雨绵绵，清晨的薄雾笼罩着旧城路面。昨天沈砚推开铁门，风灯骤灭，铜铃在雨里剧烈晃动。\n\n【修为：3层】";
  const seamNoJump = inspectSeam({
    prevChapterId: "ch-001",
    currChapterId: "ch-002",
    prevBody: body1,
    currBody: body2,
  });
  assert.ok(seamNoJump.issues.some((i) => i.kind === "weather_opener"));
  assert.ok(seamNoJump.issues.some((i) => i.kind === "micro_rewind"));

  const seamWithJump = inspectSeam({
    prevChapterId: "ch-001",
    currChapterId: "ch-002",
    prevBody: body1,
    currBody: body2,
    timeJumpWarning: "已过七日",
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
  assert.equal(panels.monotonicAlerts[0]?.key, "修为");
  assert.ok(compareStyleProfile([body1], [body2]).note.includes("X 光片"));

  const mockBible = {
    entities: [],
    states: [],
    threads: [],
    knowledge: [],
    chapters: [],
    style: { contract: "", rules: [], voiceSamples: [] },
    pending: [],
    hotState: {
      asOfChapter: 2,
      storyClock: "初秋",
      freezeFrame: "x",
      presentCast: [],
      awayCast: [],
      resourceLedger: [],
      recentHookCadence: [],
      updatedAt: "2026-01-01",
    },
  };
  assert.equal(
    auditBookRefs({ maxChapterPosition: 2, bible: mockBible, volumes: [], outlines: [] }).ok,
    true,
  );
  assert.ok(
    auditBookRefs({
      maxChapterPosition: 1,
      bible: mockBible,
      volumes: [],
      outlines: [],
    }).issues.some((i) => i.source === "hot_state"),
  );

  // 出稿扫雷与复制格式化
  assert.equal(
    scanForbiddenWords('这里有待补充的段落，以及自定敏感词"暗号"。', ["暗号"], true).totalHits,
    2,
  );
  assert.equal(
    formatForPlatformCopy('## 小节\n\n**加粗**第一段。\n\n"第二段"。', {
      indent: true,
      stripMarkdown: true,
      normalizeQuotes: true,
    }),
    "\u3000\u3000小节\n\n\u3000\u3000加粗第一段。\n\n\u3000\u3000“第二段”。",
  );
});

test("中文数字章号、四档节奏识别与内置 9 类技法库防污染/全索引校验", () => {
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
  assert.ok(cards.length >= 60);
  cards[0].steps?.push("mutated-step");
  assert.notEqual(listBuiltinTechniqueCards()[0].steps?.at(-1), "mutated-step");
  assert.equal(new Set(cards.map((c) => c.category)).size, 9);
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
  for (const c of cards) TechniqueCardSchema(c, c.id);

  const indexedIds = new Set(SYMPTOM_TECHNIQUE_INDEX.flatMap((e) => e.cardIds));
  for (const c of cards) assert.ok(indexedIds.has(c.id), `technique ${c.id} must be indexed`);
  assert.ok(searchBuiltinTechniques("开头不抓人").cards.some((c) => c.id === "tech-open-01"));
  assert.ok(
    searchBuiltinTechniques("中段重复").cards.some(
      (c) => c.id === "tech-gold-02" || c.id === "tech-pay-02",
    ),
  );
  assert.ok(searchBuiltinTechniques("主角一直赢没有波折").cards.length >= 1);
});
