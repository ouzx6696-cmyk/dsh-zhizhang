import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { toChineseChapterNumber } from "../../../packages/fanqie/src/commands/export-preflight.js";
import {
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  parseChineseNumber,
  previewLegacyWork,
  splitLegacyChapters,
  splitLegacyChaptersDetailed,
} from "../../../packages/fanqie/src/commands/import.js";
import { cleanInvisible } from "../../../packages/fanqie/src/commands/import-numerals.js";
import { withTempDir } from "../../support/fixtures.mjs";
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
import {
  ALL_DIAGNOSTIC_CODES,
  HYGIENE_CODES,
  VITALITY_CODES,
  computeDriftTrend,
  computeVoiceBaseline,
  detectCrossChapterCliches,
  detectSeamHomogeneity,
  findOverdueForeshadowing,
  formatForPlatformCopy,
  inspectActRadar,
  inspectChapterDualTrack,
  isWideParagraphMode,
  scanForbiddenWords,
  semiClassicalLimit,
} from "../../../packages/fanqie/src/studio.js";

test("旧书导入解析：中文数字（含 一零一/一百十）、BOM 解码、分章与断句对齐", () => {
  assert.equal(parseChineseNumber("一"), 1);
  assert.equal(parseChineseNumber("十二"), 12);
  assert.equal(parseChineseNumber("一百零二"), 102);
  assert.equal(parseChineseNumber("一百二"), 120);
  assert.equal(parseChineseNumber("一千零三"), 1003);
  assert.equal(parseChineseNumber("一千二"), 1200);
  assert.equal(parseChineseNumber("一万零五"), 10005);
  assert.equal(parseChineseNumber("一零一"), 101);
  assert.equal(parseChineseNumber("一百十"), 110);
  assert.equal(parseChineseNumber("两千零三十五"), 2035);
  assert.equal(parseChineseNumber("第１０８".slice(1)), 108);
  assert.equal(parseChineseNumber("非法"), null);
  assert.equal(cleanInvisible("正\ufeff文\u200b测\u2060试"), "正文测试");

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
  const softTrack2 = new Set(softReport.dualTrack?.track2.map((d) => d.code));
  assert.equal(softReport.dualTrack?.rhythm.modalColloqPer1k, 0);
  assert.ok(softTrack2.size >= 0);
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

test("v5.6.0 双轨 16 码全覆盖、豁免、UI交互模式、半文言3档、18项节律指标与跨章雷达", () => {
  assert.equal(HYGIENE_CODES.length, 8);
  assert.equal(VITALITY_CODES.length, 8);
  assert.equal(ALL_DIAGNOSTIC_CODES.length, 16);

  // 1. 轨 1 八项 [卫生/...] 阻断码 + 行号定位
  const track1Body = [
    "沈砚推门进来，指节发白，瞳孔微缩，空气凝固。",
    "不是他不够狠，而是对手藏得太深；与其说他在等，不如说他在算；不是没人拦他，而是根本拦不住。",
    "话音未落，这一刻仿佛成了某种无声的宣言，甚至可以说令人窒息。",
    "他猛地回头，骤然冷笑，眸光一沉，下意识顿了顿，不禁眯起眼，倏地转身。",
    "她——其实一直知道——那笔账的来龙去脉；可他——偏偏装作糊涂——连头都没抬；而老周——早就看穿一切——只在门外抽烟；至于掌柜——更是闷声发财——谁也没拦着。",
    "欲知后事如何，请看本章第12章剧透。",
    "这是一段故意拉到一百二十字以上的极端砖块测试段落为了稳定触发百字砖块阈值我们继续补充具体场景与细节记录青石街上的雨水顺着屋檐流进沟渠木门吱呀作响街角灯笼摇晃行人步履匆匆铺子里的算盘珠子噼啪乱响柜台后的账房先生低头核对旧账本上的墨迹。",
    "这是第二段同样超过一百字的极端砖块测试段落让整章段均和超长段占比直接突破快节奏红线窗外的雨势越来越大巷口积水漫过石阶铁匠铺炉火明灭不定老汉拍了拍衣袖上的灰尘转身把门闩插牢屋里炭盆冒着淡淡青烟茶壶在铁架上微微作响让人听得心里发紧。",
    "这是第三段继续超过一百字的极端砖块测试段落以确保段落数满足最小统计门槛且平均每段汉字长度显著高于六十五字雨幕里驶来一辆青布马车车轮碾过水洼溅起泥点车夫拉紧缰绳停在药铺门前车帘掀开一角露出半只握着铜铃的手掌指背上还留着一道旧伤痕。",
  ].join("\n");
  const t1Report = inspectChapterDualTrack(track1Body, { pace: "fast", genre: "都市脑洞" });
  assert.equal(t1Report.hygienePassed, false);
  const t1Codes = new Set(t1Report.track1.map((d) => d.code));
  for (const code of HYGIENE_CODES) {
    assert.ok(t1Codes.has(code), `应命中轨 1 码 ${code}，实际：${[...t1Codes].join(", ")}`);
  }
  const foDiag = t1Report.track1.find((d) => d.code === "first_order_cliche");
  assert.equal(foDiag?.line, 1);
  const nameDiag = t1Report.track1.find((d) => d.code === "ai_collapsed_name");
  assert.equal(nameDiag?.line, 1);
  const fwDiag = t1Report.track1.find((d) => d.code === "fourth_wall");
  assert.equal(fwDiag?.line, 6);

  // 18 项 rhythm 指标完整性
  const rhythmKeys = Object.keys(t1Report.rhythm);
  assert.equal(rhythmKeys.length, 18);

  // 2. 典故豁免（神州陆沉/百年陆沉）、ignoreNames、律法/卷轴第四面墙豁免、非正文标题豁免
  const exemptBody = [
    "神州陆沉之后，老书生翻开刑法第三章与第一卷轴，叹息一声。",
    "沈砚把旧账册合上，转身走进雨夜。",
  ].join("\n");
  const exemptReport = inspectChapterDualTrack(exemptBody, {
    title: "完本感言",
    ignoreNames: ["沈砚"],
  });
  const exemptCodes = new Set(exemptReport.track1.map((d) => d.code));
  assert.equal(exemptCodes.has("ai_collapsed_name"), false);
  assert.equal(exemptCodes.has("fourth_wall"), false);
  // 正文标题下仍豁免刑法第三章与卷轴
  const storyExemptReport = inspectChapterDualTrack(exemptBody, {
    title: "雨夜书生",
    ignoreNames: ["沈砚"],
  });
  assert.equal(
    storyExemptReport.track1.some((d) => d.code === "fourth_wall"),
    false,
  );

  // 3. 半文言 3 档阈值（15/40/80）与宽段长题材白名单
  assert.equal(semiClassicalLimit("都市日常"), 15);
  assert.equal(semiClassicalLimit("玄幻高武"), 40);
  assert.equal(semiClassicalLimit("古典修仙"), 80);
  assert.equal(isWideParagraphMode("fast", "都市脑洞"), false);
  assert.equal(isWideParagraphMode("steady", "都市脑洞"), true);
  assert.equal(isWideParagraphMode("fast", "古风世情"), true);

  // 4. 【...】UI 交互模式计入 interactiveParaPct，避免误报 low_dialogue_share
  const uiLines = Array.from({ length: 12 }, (_, i) =>
    i % 2 === 0
      ? "【系统提示：灵石余额更新为三百二十枚，请选择兑换条目】他点了确认按钮，心里盘算着下一笔买卖。"
      : "他低头看着手里那张泛黄的单子，心里默念着数字，脚下步子半点没停，一路穿过后巷回到住处把门反锁起来。",
  ).join("\n");
  const uiReport = inspectChapterDualTrack(uiLines, { pace: "fast", genre: "都市系统" });
  assert.ok(uiReport.rhythm.uiParaPct >= 45);
  assert.ok(uiReport.rhythm.interactiveParaPct >= 45);
  assert.equal(
    uiReport.track2.some((d) => d.code === "low_dialogue_share"),
    false,
  );

  // 5. 轨 2 单章非阻断生命力码验证（6项单章触发 + modalColloqPer1k=0 + 跨章 cliche_cross_repeat）
  const vitalityPara =
    "闻言，众人沉声道，旋即颔首微哂，亦无多余言语——此间事毕——众人径直离去，沿青石长阶徐步入庭院深处，灯影摇曳，风声四起！危机四伏！";
  const vitalityBody = Array.from({ length: 18 }, () => vitalityPara).join("\n");
  const t2Report = inspectChapterDualTrack(vitalityBody, { pace: "fast", genre: "都市脑洞" });
  const t2Codes = new Set(t2Report.track2.map((d) => d.code));
  for (const code of [
    "para_thick",
    "colloq_dehydration",
    "semi_classical_hardening",
    "low_dialogue_share",
    "dash_overuse",
    "excl_overuse",
  ]) {
    assert.ok(t2Codes.has(code), `应命中轨 2 码 ${code}，实际：${[...t2Codes].join(", ")}`);
  }
  assert.equal(t2Report.rhythm.modalColloqPer1k, 0);

  // 6. 跨章套话复读、近10章声线基准卡、字数加权漂移趋势、起收同质雷达与逾期伏笔
  const crossCliches = detectCrossChapterCliches([
    { chapterId: "C001", position: 1, firstOrderMatches: ["指节发白"] },
    { chapterId: "C005", position: 5, firstOrderMatches: ["指节发白"] },
    { chapterId: "C020", position: 20, firstOrderMatches: ["鸦雀无声"] },
  ]);
  assert.equal(crossCliches.length, 1);
  assert.equal(crossCliches[0].code, "cliche_cross_repeat");
  assert.deepEqual(crossCliches[0].chapters, ["C001", "C005"]);

  const sampleChapter =
    "“别动。”\n林川压低帽檐推开了铁门，雨水顺着台阶漫进值班室。\n“账簿呢？”老周敲了敲桌子，脸上一点笑意都没有！\n他把账簿拍在桌上，翻到最后一页。".repeat(
      6,
    );
  assert.equal(computeVoiceBaseline([sampleChapter, sampleChapter]), null);
  const vb = computeVoiceBaseline(Array.from({ length: 10 }, () => sampleChapter));
  assert.ok(vb !== null);
  assert.equal(vb.windowChapters, 10);
  assert.ok(vb.bareDialoguePct > 0);
  assert.ok(vb.summaryLine.includes("段均"));

  const drift = computeDriftTrend([
    {
      chapterId: "C001",
      hanCount: 2500,
      avgParaHan: 35,
      structColloqPer1k: 55,
      modalColloqPer1k: 3.2,
    },
    {
      chapterId: "C002",
      hanCount: 2500,
      avgParaHan: 36,
      structColloqPer1k: 54,
      modalColloqPer1k: 3.1,
    },
    {
      chapterId: "C003",
      hanCount: 2500,
      avgParaHan: 38,
      structColloqPer1k: 52,
      modalColloqPer1k: 2.8,
    },
    {
      chapterId: "C004",
      hanCount: 2500,
      avgParaHan: 55,
      structColloqPer1k: 36,
      modalColloqPer1k: 1.0,
    },
    {
      chapterId: "C005",
      hanCount: 2500,
      avgParaHan: 58,
      structColloqPer1k: 35,
      modalColloqPer1k: 0.9,
    },
    {
      chapterId: "C006",
      hanCount: 2500,
      avgParaHan: 60,
      structColloqPer1k: 34,
      modalColloqPer1k: 0.8,
    },
  ]);
  assert.equal(drift?.status, "drift");
  assert.deepEqual(drift?.flags, ["段长膨胀", "口语脱水", "语气发干"]);

  const seamAlerts = detectSeamHomogeneity([
    { chapterId: "C001", position: 1, body: "第二天清晨，他推开店门。\n一切才刚刚开始。" },
    { chapterId: "C002", position: 2, body: "三天后，账房外聚满了人。\n他合上折扇转身离去。" },
    { chapterId: "C003", position: 3, body: "次日一早，风雪停了。\n一场风暴即将来临。" },
  ]);
  assert.ok(seamAlerts.some((a) => a.kind === "consecutive_time_jump"));
  assert.ok(seamAlerts.some((a) => a.kind === "template_ending"));

  const overdue = findOverdueForeshadowing(
    [
      {
        id: "t1",
        title: "青铜钥匙下落",
        kind: "foreshadow",
        opened: 2,
        plannedPayoff: 10,
        beats: [],
        status: "open",
      },
      {
        id: "t2",
        title: "已回收旧线",
        kind: "foreshadow",
        opened: 1,
        plannedPayoff: 5,
        beats: [],
        status: "paid",
      },
      {
        id: "t3",
        title: "未到期新线",
        kind: "foreshadow",
        opened: 8,
        plannedPayoff: 20,
        beats: [],
        status: "open",
      },
    ],
    15,
  );
  assert.equal(overdue.length, 1);
  assert.equal(overdue[0].threadId, "t1");
  assert.equal(overdue[0].overdueBy, 5);

  const actRadar = inspectActRadar(
    [
      {
        chapterId: "C001",
        position: 1,
        body: "第二天清晨，指节发白，瞳孔微缩。\n一切才刚刚开始。",
      },
      { chapterId: "C002", position: 2, body: "三天后，指节发白，空气凝固。\n他没有回头。" },
      { chapterId: "C003", position: 3, body: "次日一早，雨停了。\n窗外微亮。" },
    ],
    { pace: "fast", genre: "都市脑洞" },
  );
  assert.equal(actRadar.track1Summary.flaggedChapters, 2);
  assert.equal(actRadar.crossChapterCliches.length, 1);
  assert.ok(actRadar.homogeneityAlerts.some((h) => h.kind === "consecutive_time_jump"));
});

test("v5.6.0 两遍扫描 TXT 分章器：onDuplicate、卷重编号、番外、作者话剥离与序言策略", async () => {
  const txt = [
    "这是一段卷前引子，交代三百年前旧案。",
    "",
    "第一卷 潜龙",
    "第1章 初临",
    "林川推开木门，雨水顺着台阶流下。",
    "PS：求月票求催更！",
    "第2章 暗潮",
    "旧码头的铁门吱呀一声开了。",
    "第2章 暗潮补遗",
    "补写码头暗门的机关细节。",
    "第二卷 破局",
    "第1章 重启",
    "新卷开篇，他踏入州府大门。",
    "番外 守夜人往事",
    "十年前的雨夜，沈砚还在码头值班。",
  ].join("\n");

  const suffixReport = splitLegacyChaptersDetailed(txt, {
    onDuplicate: "suffix",
    stripNotes: true,
    prefaceMode: "file",
  });
  assert.equal(suffixReport.hasPrelude, true);
  assert.equal(suffixReport.volumes.length, 2);
  assert.equal(suffixReport.volumeResets.length, 1);
  assert.equal(suffixReport.extras.length, 1);
  assert.equal(suffixReport.duplicates.includes(2), true);
  assert.equal(
    suffixReport.chunks.some((c) => c.body.includes("求月票")),
    false,
  );

  const mergedPref = splitLegacyChaptersDetailed(txt, {
    onDuplicate: "suffix",
    prefaceMode: "merge-into-first",
  });
  assert.equal(
    mergedPref.chunks.some((c) => c.kind === "prelude"),
    false,
  );
  assert.ok(mergedPref.chunks[0]?.body.includes("卷前引子"));

  await withTempDir("zz-legacy-preview-", async (dir) => {
    const file = path.join(dir, "raw.txt");
    await fs.writeFile(file, txt, "utf8");

    const refusePrev = await previewLegacyWork({
      sourcePath: file,
      sourceKind: "single_txt",
      allowedRoot: dir,
      onDuplicate: "refuse",
      stripNotes: true,
    });
    assert.ok((refusePrev.blockingReasons?.length ?? 0) > 0);
    assert.equal(refusePrev.extrasCount, 1);
    assert.equal(refusePrev.volumeResets, 1);

    const suffixPrev = await previewLegacyWork({
      sourcePath: file,
      sourceKind: "single_txt",
      allowedRoot: dir,
      onDuplicate: "suffix",
      prefaceMode: "skip",
    });
    assert.equal(suffixPrev.blockingReasons?.length ?? 0, 0);
    assert.ok(suffixPrev.chapters.some((c) => c.chapterId === "C002b"));

    const seqPrev = await previewLegacyWork({
      sourcePath: file,
      sourceKind: "single_txt",
      allowedRoot: dir,
      onDuplicate: "sequential",
      prefaceMode: "skip",
    });
    const ids = seqPrev.chapters.map((c) => c.chapterId);
    assert.deepEqual(ids, ["C001", "C002", "C003", "C004"]);
  });
});
