import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import {
  evaluateAntiGaming,
  pickRotatedStyles,
  resolveDraftTrack,
  validateTitleMatrix,
  verifyClaimsAgainstSources,
} from "../../../packages/toutiao/src/domain/article-rules.js";
import { extractClaimCandidates } from "../../../packages/toutiao/src/domain/claims.js";
import {
  ARTICLE_STATUSES,
  assertArticleTransition,
  FIXED_DELIVERY_ENDING,
  isArticleLockedStatus,
} from "../../../packages/toutiao/src/domain/status.js";
import { createRulesBridge } from "../../../packages/toutiao/src/rules/index.js";
import {
  escapeCsvFormula,
  parseCsvRows,
  unescapeCsvFormula,
} from "../../../packages/toutiao/src/rules/csv.js";
import { runLedgerAdd, runLedgerStatus } from "../../../packages/toutiao/src/rules/ledger-store.js";
import { evaluateDraftFile } from "../../../packages/toutiao/src/rules/qa-card.js";
import { countTitleLength } from "../../../packages/toutiao/src/rules/text-length.js";
import {
  listDraftFiles,
  readLatestDraftFile,
} from "../../../packages/toutiao/src/storage/articles.js";
import { withTempDir } from "../../support/fixtures.mjs";

test("toutiao fixed ending sentence and status state machine enforce transitions", () => {
  assert.equal(FIXED_DELIVERY_ENDING, "——AI 到此止步。是否采用、何时发布由你决定。");
  assert.deepEqual(
    [...ARTICLE_STATUSES],
    ["初稿待改", "待验收", "已验收", "验收退回", "已交稿", "已发"],
  );
  assert.equal(isArticleLockedStatus("已交稿"), true);
  assert.equal(isArticleLockedStatus("已发"), true);
  assert.equal(isArticleLockedStatus("已验收"), false);

  assert.doesNotThrow(() => assertArticleTransition("初稿待改", "待验收"));
  assert.doesNotThrow(() => assertArticleTransition("待验收", "已验收"));
  assert.doesNotThrow(() => assertArticleTransition("已验收", "已交稿"));
  assert.doesNotThrow(() => assertArticleTransition("已交稿", "已发"));

  assert.throws(
    () => assertArticleTransition("初稿待改", "已交稿"),
    (err) => isAppError(err, "gate.denied"),
  );
  assert.throws(
    () => assertArticleTransition("已交稿", "初稿待改"),
    (err) => isAppError(err, "gate.denied"),
  );
  assert.throws(
    () => assertArticleTransition("已发", "已交稿"),
    (err) => isAppError(err, "gate.denied"),
  );
  assert.throws(
    () => assertArticleTransition("已发", "初稿待改"),
    (err) => isAppError(err, "gate.denied"),
  );
});

test("toutiao pure-TS limits、styles 与 checkCard 校验正确", async () => {
  const bridge = createRulesBridge();
  const limits = await bridge.limits();
  assert.equal(limits.ok, true);
  assert.equal(limits.title_max, 34);
  assert.equal(limits.pass_score, 84);
  assert.ok(limits.drivers.includes("账本型"));
  assert.ok(limits.lines.includes("资讯线"));

  const styles = await bridge.styles();
  assert.ok(styles.allOpenings.length >= 6);
  assert.ok(styles.allEndings.length >= 5);

  await withTempDir("zz-tt-card-", async (dir) => {
    const good = path.join(dir, "good.json");
    const bad = path.join(dir, "bad.json");
    await fs.writeFile(good, JSON.stringify({ 内容线: "资讯线", 主标题: "测试标题" }), "utf8");
    await fs.writeFile(bad, JSON.stringify({ 主标题: 3 }), "utf8");
    assert.deepEqual(await bridge.checkCard(good), { ok: true, errors: [] });
    const res = await bridge.checkCard(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join(""), /主标题/);
  });
});

test("头条起稿赛道解析、标题字素计数、标题矩阵校验、风格轮换与防刷分对比", async () => {
  assert.equal(resolveDraftTrack({ genre: "微头条", driver: "新闻型" }), "micro");
  assert.equal(resolveDraftTrack({ genre: "微头条" }), "micro");
  assert.equal(resolveDraftTrack({ genre: "深长图文", driver: "故事型" }), "story");
  assert.equal(resolveDraftTrack({ genre: "短图文", driver: "账本型" }), "news");

  const emojiTitle = "🔥".repeat(17);
  assert.equal(emojiTitle.length, 34);
  assert.equal(countTitleLength(emojiTitle), 17);
  assert.equal(countTitleLength("👨‍👩‍👧‍👦e\u0301𠮷"), 3);

  const twentyEmoji = "🔥".repeat(20);
  const emojiMatrix = validateTitleMatrix(
    [
      { text: twentyEmoji, motif: "m1" },
      { text: `${twentyEmoji}一`, motif: "m2" },
      { text: `${twentyEmoji}二`, motif: "m3" },
      { text: `${twentyEmoji}三`, motif: "m1" },
      { text: `${twentyEmoji}四`, motif: "m2" },
    ],
    34,
  );
  assert.equal(emojiMatrix.valid.length, 5);

  const matrix = validateTitleMatrix(
    [
      { text: "标题一：菜市场早市三笔账", motif: "账本" },
      { text: "标题二：排骨差价背后的门道", motif: "反转" },
      { text: "标题三：老陈为何六点半进门", motif: "人物" },
      { text: "标题四：绿叶菜怎么买最省心", motif: "实用" },
      { text: "标题五：这笔买菜钱别白花", motif: "提醒" },
      { text: "超长标题".repeat(12), motif: "账本" },
    ],
    34,
  );
  assert.equal(matrix.valid.length, 5);
  assert.equal(matrix.dropped.length, 1);

  const rotated = pickRotatedStyles(
    ["直球", "场景"],
    ["提问"],
    ["直球", "场景", "反差"],
    ["提问", "留白"],
  );
  assert.equal(rotated.openingStyle, "反差");
  assert.equal(rotated.endingStyle, "留白");

  const gaming = evaluateAntiGaming(
    "早上六点半进门买菜。\n\n排骨便宜四块钱。",
    "## 先说结论\n\n说白了老实说讲真，早上六点半进门买菜。\n\n## 再算一笔账\n\n其实吧，排骨便宜四块钱。",
  );
  assert.ok(gaming.oralDelta > 0);
  assert.ok(gaming.headingDelta > 0);
  assert.equal(gaming.warnings.length, 2);

  const bridge = createRulesBridge();
  const qaEmoji = await bridge.qa({
    text: `# ${twentyEmoji}\n\n清晨七点老陈在菜场口算账，一斤西红柿三块五。\n\n邻居王姨顺手递过布袋笑着接话。\n\n你家附近菜价最近涨了吗？`,
    mode: "short",
  });
  assert.equal(qaEmoji.title_len, 20);
  assert.equal(
    qaEmoji.hard_gates.some((g) => g.includes("标题超")),
    false,
  );

  const qaOver = await bridge.qa({
    text: `# ${"🔥".repeat(35)}\n\n清晨七点老陈出门买菜。\n\n你觉得呢？`,
    mode: "short",
  });
  assert.equal(qaOver.title_len, 35);
  assert.equal(
    qaOver.hard_gates.some((g) => g.includes("标题超")),
    true,
  );
});

test("toutiao claim extraction, source verification, and compliance hard gates", async () => {
  const draft = [
    "2026年10月15日，国家统计局公布居民消费价格同比上涨1.2%。",
    "“这一政策将在年底前全面落地。”一位负责人表示。",
  ].join("\n");
  const claims = extractClaimCandidates(draft);
  assert.ok(claims.some((c) => c.kind === "number" && c.text === "1.2%"));
  assert.ok(
    claims.some((c) => c.kind === "quote" && c.text.includes("这一政策将在年底前全面落地")),
  );
  assert.ok(claims.some((c) => c.kind === "date" && c.text.includes("2026年10月15日")));
  assert.ok(claims.some((c) => c.kind === "entity" && c.text.includes("国家统计局")));

  const verified = verifyClaimsAgainstSources("居民消费价格同比上涨1.2%，另一项数据增长5.8%。", [
    { id: "s1", text: "国家统计局公布居民消费价格同比上涨1.2%。", hash: "hash-s1-v1" },
  ]);
  const c1 = verified.claims.find((c) => c.text === "1.2%");
  const c2 = verified.claims.find((c) => c.text === "5.8%");
  assert.equal(c1?.status, "located");
  assert.equal(c1.reviewRequired, true);
  assert.equal(c1?.sourceId, "s1");
  assert.equal(c1?.sourceHash, "hash-s1-v1");
  assert.equal(c2?.status, "unlocated");
  assert.equal(verified.locatedCount, 1);
  assert.ok(verified.unlocatedCount >= 1);

  const zeroSrc = verifyClaimsAgainstSources("2026年10月15日，全国社保基金累计结余增长3.4%。", []);
  assert.ok(
    zeroSrc.claims.length > 0 && zeroSrc.claims.every((item) => item.status === "unlocated"),
  );

  await withTempDir("zhizhang-tt-comp-", async (dir) => {
    const okFile = path.join(dir, "ok.md");
    const badFile = path.join(dir, "bad.md");
    const compFile = path.join(dir, "comp.md");
    const body = "这事儿说白了很简单，邻居老周前两天去菜市场买菜，花了三十块钱买了两斤排骨。\n\n";
    await fs.writeFile(okFile, `# ${"甲".repeat(34)}\n\n${body}${FIXED_DELIVERY_ENDING}\n`, "utf8");
    await fs.writeFile(
      badFile,
      `# ${"甲".repeat(35)}\n\n${body}${FIXED_DELIVERY_ENDING}\n`,
      "utf8",
    );
    await fs.writeFile(
      compFile,
      "# 稳赚不赔的内幕消息来了\n\n我是AI助手，今天教你保本高收益躺赚秘诀。\n",
      "utf8",
    );

    const bridge = createRulesBridge();
    assert.equal(
      (await bridge.qa({ file: okFile })).hard_gates.some((g) => g.includes("标题超34字")),
      false,
    );
    assert.equal(
      (await bridge.qa({ file: badFile })).hard_gates.some((g) => g.includes("标题超34字")),
      true,
    );

    const qa = await evaluateDraftFile({ file: compFile });
    assert.ok(qa.hard_gates.length > 0 && qa.passed === false);
  });
});

test("toutiao de-gamed QA rewards natural prose and handles punctuation, AI terms, and detail ceiling", async () => {
  const bridge = createRulesBridge();
  await withTempDir("zhizhang-tt-degamed-", async (dir) => {
    const cleanText = [
      "# 菜市场这三笔账算清楚再买菜",
      "",
      "## 先看早市价差",
      "",
      "早上六点半进门，排骨每斤便宜四块钱。摊主老陈把带骨和纯瘦分开摆，熟客顺手挑两斤，一顿饭就能省下一碗面钱。",
      "",
      "到了九点以后，好部位挑得差不多了，剩下边角料看着便宜，回家剔骨才发现并不划算。买菜这事，时间比讲价管用。",
      "",
      "## 再算损耗和存放",
      "",
      "绿叶菜一次别囤三天，冰箱放蔫了扔掉一半，等于单价翻倍。按两顿分量买，既新鲜又不浪费。",
      "",
      FIXED_DELIVERY_ENDING,
    ].join("\n");
    const stuffedText = [
      "# 菜市场这三笔账算清楚再买菜",
      "",
      "## 先看早市价差",
      "",
      "说白了，老实说，讲真，其实呢，哎呀，你想想，排骨便宜四块钱——真的吗……真香！",
      "",
      "说白了，老实说，讲真，其实吧，哎呀，你说呢，早市就是这样——太卷了……真香！",
      "",
      "说白了，老实说，讲真，其实呢，哎呀，你想想——买菜要赶早……别冲动——真香……哈哈！",
      "",
      "说白了，老实说，讲真，其实吧，哎呀——再看看……这事儿——真复杂……算了吧！",
      "",
      FIXED_DELIVERY_ENDING,
    ].join("\n");

    const cleanFile = path.join(dir, "clean.md");
    const stuffedFile = path.join(dir, "stuffed.md");
    await fs.writeFile(cleanFile, cleanText, "utf8");
    await fs.writeFile(stuffedFile, stuffedText, "utf8");

    const cleanQa = await evaluateDraftFile({ file: cleanFile });
    const stuffedQa = await evaluateDraftFile({ file: stuffedFile });
    const scoreOf = (qa, key) => qa.items.find((item) => item.key === key)?.score ?? -1;
    assert.ok(scoreOf(cleanQa, "ai") > scoreOf(stuffedQa, "ai"));
    assert.ok(scoreOf(cleanQa, "read") >= scoreOf(stuffedQa, "read"));
    assert.ok((await bridge.qa({ file: cleanFile })).overall >= 70);
  });

  const memQa = await bridge.qa({
    text: "# 标题\n\n老李头早起去菜场买了三斤豆腐，花了九块钱。\n\n老板笑着抹掉零头，你怎么看。",
    mode: "micro",
  });
  assert.equal(memQa.ok, true);
  assert.equal(memQa.items.length, 6);
  assert.ok(Array.isArray(memQa.ai_traces));

  const translitQa = await bridge.qa({
    text: [
      "去年底《哈利·波特》重映场门口，邻居陈叔端着保温杯问我国产AI模型价格连降三次到底省不省钱，顺手翻了翻他孙子买的新版设定集和电影票根，笑称现在连老人家都要学会看参数表了。",
      "",
      "我掏出手机给他看记账单，普通人用手机AI助手整理每周材料只花了14块电费和2小时核对时间，之前光各种表格排版外包每月就得掏好几百，现在自己十分钟就能顺一遍。",
      "",
      "按小区几个自由职业朋友上月汇总的三张表算下来，每周三次例会记录、季度报销核验、日常合同归档与周报归纳加起来也就32块钱成本，大家各自算完都觉得省心不少。",
      "",
      "你现在每个月在工具订阅和效率软件上实际花了多少，家里人平时会用这类工具帮忙算账吗，欢迎在评论区聊聊你的真实花费与使用体验，也给大伙儿做个参考。",
    ].join("\n"),
    mode: "micro",
  });
  const compOf = (qa) => qa.items.find((it) => it.key === "compliance")?.score ?? -1;
  assert.equal(compOf(translitQa), 100);
  assert.equal(
    translitQa.hard_gates.some((g) => g.includes("AI") || g.includes("非规范标点")),
    false,
  );
  assert.equal(
    (translitQa.warnings ?? []).some((r) => r.includes("装饰符号")),
    false,
  );

  const bulletQa = await bridge.qa({
    text: "· 第一条要点清单。\n\n欢迎评论区聊聊。".repeat(12),
    mode: "micro",
  });
  assert.ok((bulletQa.warnings ?? []).some((r) => r.includes("装饰符号")));

  const selfLeakQa = await bridge.qa({
    text: "作为AI语言模型，我来帮你写一段总结。大家觉得怎么样，欢迎在评论区留言。",
    mode: "micro",
  });
  assert.ok(compOf(selfLeakQa) <= 60);

  const longSentenceBody = [
    "清晨",
    "上午",
    "中午",
    "午后",
    "傍晚",
    "晚上",
    "周二",
    "周三",
    "周四",
    "周五",
  ]
    .map(
      (prefix) => `${prefix}陈叔从北门出发去早市挑菜再顺路核对自家账本一共花了三十三块钱还算清白。`,
    )
    .join("\n\n");
  const cliffQa = await bridge.qa({ text: longSentenceBody, mode: "micro" });
  assert.ok((cliffQa.items.find((it) => it.key === "read")?.score ?? 0) >= 85);

  const richDetail = await bridge.qa({
    text: [
      "清晨七点半，老陈拎着一叠泛黄的缴费单走进社区服务大厅，取号机前面已经排了十来位街坊，大伙儿都在打听物业水电退费的新口径。",
      "",
      "窗口大姐接过蓝色回执单仔细核对了两遍，指着盖章处说：“您这户多收的那180元差额明天就会统一打回原卡。”",
      "",
      "排在后头的大爷凑过来笑着补了一句：“我上个月也是按这个流程退了240元，银行短信第三天准时提醒到账了。”",
      "",
      "旁边复核的会计顺手在登记簿上划了个勾：“把窗口给的回执单拍照留存好，真要碰到延迟到账的情况直接带原件来复查。”",
      "",
      "老陈把叠整齐的回执单塞进帆布包内袋，“省下的买菜钱够家里添两顿肉了，”走出门时太阳刚好晒暖台阶，你家最近办过类似退费吗，欢迎评论区聊聊。",
    ].join("\n"),
    mode: "micro",
  });
  assert.ok((richDetail.items.find((it) => it.key === "detail")?.score ?? 0) > 82);
});

test("toutiao CSV parser, formula escaping, date validation, and draft listing ignore -alt-", async () => {
  assert.throws(
    () => parseCsvRows('a,"unclosed\nb'),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.throws(() => parseCsvRows('a,"b"c,d\n'), /非法字符/);
  assert.throws(() => parseCsvRows('a,b"c,d\n'), /双引号/);
  assert.equal(escapeCsvFormula("  =cmd|'/C calc'!A0"), "'  =cmd|'/C calc'!A0");
  assert.equal(escapeCsvFormula("\n+SUM(A1)"), "'\n+SUM(A1)");
  assert.equal(escapeCsvFormula("-12.5%"), "-12.5%");
  assert.equal(unescapeCsvFormula("'  =SUM(1)"), "  =SUM(1)");

  await withTempDir("zhizhang-tt-csv-", async (dir) => {
    const artDir = path.join(dir, "art-1");
    await fs.mkdir(path.join(artDir, "drafts"), { recursive: true });
    await fs.writeFile(path.join(artDir, "drafts", ".hidden.md"), "hidden", "utf8");
    await fs.writeFile(path.join(artDir, "drafts", "rev-001-alt-1.md"), "alt", "utf8");
    await fs.writeFile(path.join(artDir, "drafts", "rev-001.md"), "# 正式草稿\n\n内容", "utf8");
    assert.deepEqual(
      (await listDraftFiles(artDir)).map((f) => f.file),
      ["rev-001.md"],
    );
    assert.equal((await readLatestDraftFile(artDir))?.file, "rev-001.md");

    const cardPath = path.join(dir, "card.json");
    await fs.writeFile(
      cardPath,
      JSON.stringify({
        体裁: "短图文",
        主驱动: "账本型",
        内容线: "资讯线",
        主标题: "养老金补发新通知，满足三项条件即可申领",
      }),
      "utf8",
    );
    const badDate = await runLedgerAdd({
      card: cardPath,
      ledger: path.join(dir, "ledger.csv"),
      date: "2026-02-29",
    });
    assert.equal(badDate.ok, false);
    assert.equal(badDate.code, "INVALID_INPUT");

    const missingCard = await runLedgerAdd({
      card: path.join(dir, "missing-card.json"),
      ledger: path.join(dir, "ledger.csv"),
    });
    assert.equal(missingCard.code, "NOT_FOUND");

    const badTo = await runLedgerStatus({
      title: "养老金补发新通知，满足三项条件即可申领",
      to: "瞎写状态",
      ledger: path.join(dir, "ledger.csv"),
    });
    assert.equal(badTo.code, "INVALID_INPUT");
  });
});
