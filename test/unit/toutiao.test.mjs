import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { FIXED_DELIVERY_ENDING, ARTICLE_STATUSES, assertArticleTransition } = await importTs(
  "packages/toutiao/src/domain/status.ts",
);
const { extractClaimCandidates } = await importTs("packages/toutiao/src/domain/index.ts");
const { createRulesBridge } = await importTs("packages/toutiao/src/rules/index.ts");
const { escapeCsvFormula, parseCsvRows, unescapeCsvFormula } = await importTs(
  "packages/toutiao/src/rules/csv.ts",
);
const { runLedgerAdd, runLedgerStatus, runMetricsImport } = await importTs(
  "packages/toutiao/src/rules/ledger-store.ts",
);
const { listDraftFiles, readLatestDraftFile } = await importTs(
  "packages/toutiao/src/storage/articles.ts",
);
const { evaluateDraftFile } = await importTs("packages/toutiao/src/rules/qa-card.ts");
const {
  filterChangedParagraphClaims,
  mergeFactResults,
  resolveDraftTrack,
  selectBestDraftCandidate,
} = await importTs("packages/toutiao/src/pipelines/article/rules.ts");
const { isAppError } = await importTs("packages/core/src/errors/index.ts");

test("toutiao fixed ending sentence and status state machine enforce transitions", () => {
  assert.equal(FIXED_DELIVERY_ENDING, "——AI 到此止步。是否采用、何时发布由你决定。");
  assert.deepEqual([...ARTICLE_STATUSES], ["初稿待改", "待验收", "已验收", "验收退回", "已交稿"]);

  assert.doesNotThrow(() => assertArticleTransition("初稿待改", "待验收"));
  assert.doesNotThrow(() => assertArticleTransition("待验收", "已验收"));
  assert.doesNotThrow(() => assertArticleTransition("已验收", "已交稿"));

  assert.throws(
    () => assertArticleTransition("初稿待改", "已交稿"),
    (err) => isAppError(err, "gate.denied"),
  );
  assert.throws(
    () => assertArticleTransition("已交稿", "初稿待改"),
    (err) => isAppError(err, "gate.denied"),
  );
});

test("toutiao pure-TS rules bridge limits and qa enforce 34-char title max", async () => {
  const bridge = createRulesBridge();
  const limits = await bridge.limits();
  assert.equal(limits.ok, true);
  assert.equal(limits.title_max, 34);
  assert.equal(limits.pass_score, 84);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-toutiao-"));
  try {
    const okTitle = "甲".repeat(34);
    const tooLongTitle = "甲".repeat(35);
    const body = "这事儿说白了很简单，邻居老周前两天去菜市场买菜，花了三十块钱买了两斤排骨。\n\n";

    const okFile = path.join(dir, "ok.md");
    await fs.writeFile(okFile, `# ${okTitle}\n\n${body}${FIXED_DELIVERY_ENDING}\n`, "utf8");
    const okQa = await bridge.qa({ file: okFile });
    assert.ok(!okQa.hard_gates.some((g) => g.includes("标题超34字")));

    const badFile = path.join(dir, "bad.md");
    await fs.writeFile(badFile, `# ${tooLongTitle}\n\n${body}${FIXED_DELIVERY_ENDING}\n`, "utf8");
    const badQa = await bridge.qa({ file: badFile });
    assert.ok(badQa.hard_gates.some((g) => g.includes("标题超34字")));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("头条起稿赛道解析与多路起稿择优选择覆盖蓝图且规范的候选", () => {
  assert.equal(resolveDraftTrack({ genre: "微头条", driver: "新闻型" }), "micro");
  assert.equal(resolveDraftTrack({ genre: "深长图文", driver: "故事型" }), "story");
  assert.equal(resolveDraftTrack({ genre: "短图文", driver: "账本型" }), "news");

  const blueprint = {
    angle: "成本拆解",
    sections: [
      { heading: "一笔实在账", keyPoints: ["电费"] },
      { heading: "真正的拐点", keyPoints: ["时间"] },
    ],
  };
  const weak = "很短的草稿，没有标题也没有小标题。";
  const strong = [
    "# 菜市场三笔账算明白",
    "",
    "## 一笔实在账",
    "",
    "第一段内容足够扎实，交代人物与具体花费细节。".repeat(12),
    "",
    "第二段继续补充对比案例与现场细节。".repeat(12),
    "",
    "## 真正的拐点",
    "",
    "第三段转入趋势分析，给出可验证的数字逻辑。".repeat(12),
    "",
    "第四段收束全文，留出讨论空间。".repeat(12),
  ].join("\n");

  const picked = selectBestDraftCandidate([weak, strong], "菜市场三笔账算明白", blueprint);
  assert.equal(picked.index, 1);
  assert.equal(picked.draft, strong);
});

test("toutiao extractClaimCandidates extracts numeric and quoted claims", () => {
  const draft = [
    "2026年10月15日，国家统计局公布居民消费价格同比上涨1.2%。",
    "“这一政策将在年底前全面落地。”一位负责人表示。",
  ].join("\n");

  const claims = extractClaimCandidates(draft);
  assert.ok(claims.some((c) => c.kind === "number" && c.text === "1.2%"));
  assert.ok(
    claims.some((c) => c.kind === "quote" && c.text.includes("这一政策将在年底前全面落地")),
  );
});

test("toutiao extractClaimCandidates extracts date and organization entity claims", () => {
  const draft = "2026年10月15日，国家统计局公布居民消费价格同比上涨1.2%。";
  const claims = extractClaimCandidates(draft);
  assert.ok(claims.some((c) => c.kind === "date" && c.text.includes("2026年10月15日")));
  assert.ok(claims.some((c) => c.kind === "entity" && c.text.includes("国家统计局")));
});

test("mergeFactResults downgrades fabricated quotes and filterChangedParagraphClaims detects source changes", () => {
  const draft = "居民消费价格同比上涨1.2%，另一项数据增长5.8%。";
  const claims = extractClaimCandidates(draft);
  const c1 = claims.find((c) => c.text === "1.2%");
  const c2 = claims.find((c) => c.text === "5.8%");
  assert.ok(c1 && c2);
  const { merged } = mergeFactResults(
    [c1, c2],
    {
      claims: [
        {
          id: c1.id,
          status: "supported",
          sourceId: "s1",
          evidence: "居民消费价格同比上涨1.2%",
        },
        {
          id: c2.id,
          status: "supported",
          sourceId: "s1",
          evidence: "模型编造的不存在引文5.8%",
        },
      ],
    },
    [{ id: "s1", text: "国家统计局公布居民消费价格同比上涨1.2%。", hash: "hash-s1-v1" }],
  );
  assert.equal(merged[0].status, "supported");
  assert.equal(merged[0].sourceHash, "hash-s1-v1");
  assert.equal(merged[1].status, "unlocated", "来源中不存在的引文必须降级为 unlocated");

  const reusedCheck = filterChangedParagraphClaims(draft, merged, new Map([["s1", "hash-s1-v1"]]));
  assert.equal(reusedCheck.reused.length, 1);

  const changedCheck = filterChangedParagraphClaims(draft, merged, new Map([["s1", "hash-s1-v2"]]));
  assert.equal(changedCheck.reused.length, 0, "来源内容变化后旧 supported 结论必须重新核对");
  assert.ok(changedCheck.toVerify.length >= 2);
});

test("toutiao de-gamed qa score rewards natural prose and penalizes oral-filler / dash stuffing", async () => {
  const bridge = createRulesBridge();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-tt-degamed-"));
  try {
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
    const cleanAi = scoreOf(cleanQa, "ai");
    const stuffedAi = scoreOf(stuffedQa, "ai");
    const cleanRead = scoreOf(cleanQa, "read");
    const stuffedRead = scoreOf(stuffedQa, "read");
    assert.ok(cleanAi > stuffedAi, `自然行文 AI 分 (${cleanAi}) 应高于硬塞口语词 (${stuffedAi})`);
    assert.ok(
      cleanRead >= stuffedRead,
      `自然行文可读性 (${cleanRead}) 不应低于硬塞破折号/省略号 (${stuffedRead})`,
    );
    const bridgeClean = await bridge.qa({ file: cleanFile });
    assert.ok(bridgeClean.overall >= 70);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("toutiao CSV parser rejects unclosed quotes, escapes whitespace/newline formulas, and validates card dates", async () => {
  assert.throws(
    () => parseCsvRows('a,"unclosed\nb'),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.equal(escapeCsvFormula("  =cmd|'/C calc'!A0"), "'  =cmd|'/C calc'!A0");
  assert.equal(escapeCsvFormula("\n+SUM(A1)"), "'\n+SUM(A1)");
  assert.equal(escapeCsvFormula("-12.5%"), "-12.5%");
  assert.equal(unescapeCsvFormula("'  =SUM(1)"), "  =SUM(1)");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-tt-date-"));
  try {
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
    assert.equal(badDate.ok, false, "2026-02-29 非法历法日期应校验失败");
    assert.equal(badDate.code, "INVALID_INPUT");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("toutiao mergeFactResults maps 0-source claims to unlocated and compliance/identity checks fire hard_gates", async () => {
  const claims = extractClaimCandidates("2026年10月15日，全国社保基金累计结余增长3.4%。");
  const { merged } = mergeFactResults(
    claims,
    {
      claims: claims.map((c) => ({
        id: c.id,
        status: "supported",
        sourceId: "",
        evidence: c.text,
      })),
    },
    [],
  );
  assert.ok(merged.every((item) => item.status === "unlocated"));

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-tt-comp-"));
  try {
    const file = path.join(dir, "bad-comp.md");
    await fs.writeFile(
      file,
      "# 稳赚不赔的内幕消息来了\n\n我是AI助手，今天教你保本高收益躺赚秘诀。\n",
      "utf8",
    );
    const qa = await evaluateDraftFile({ file });
    assert.ok(qa.hard_gates.length > 0 && qa.passed === false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("toutiao 统一草稿读取、台账状态校验、重复指标拦截及内存 QA 明细", async () => {
  const bridge = createRulesBridge();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-tt-reg-"));
  try {
    // 1. listDraftFiles / readLatestDraftFile 忽略 -alt- 与点文件
    const artDir = path.join(dir, "art-1");
    await fs.mkdir(path.join(artDir, "drafts"), { recursive: true });
    await fs.writeFile(path.join(artDir, "drafts", ".hidden.md"), "hidden", "utf8");
    await fs.writeFile(path.join(artDir, "drafts", "rev-001-alt-1.md"), "alt", "utf8");
    await fs.writeFile(path.join(artDir, "drafts", "rev-001.md"), "# 正式草稿\n\n内容", "utf8");
    const files = await listDraftFiles(artDir);
    assert.deepEqual(
      files.map((f) => f.file),
      ["rev-001.md"],
    );
    assert.equal((await readLatestDraftFile(artDir))?.file, "rev-001.md");

    // 2. 缺失 card 报 NOT_FOUND；非法状态拦截；合法 "已发" 放行；重复 articleId 拦截 metrics
    const ledgerPath = path.join(dir, "ledger.csv");
    const missingCard = await runLedgerAdd({
      card: path.join(dir, "missing-card.json"),
      ledger: ledgerPath,
    });
    assert.equal(missingCard.code, "NOT_FOUND");
    const cardPath = path.join(dir, "card.json");
    await fs.writeFile(
      cardPath,
      JSON.stringify({
        体裁: "短图文",
        主驱动: "账本型",
        内容线: "资讯线",
        主标题: "社区早市价格透明之后，老周三个月多赚一倍",
      }),
      "utf8",
    );
    const badStatus = await runLedgerAdd({
      card: cardPath,
      ledger: ledgerPath,
      articleId: "art-1",
      status: "非法状态",
    });
    assert.equal(badStatus.code, "INVALID_INPUT");
    assert.equal(
      (await runLedgerAdd({ card: cardPath, ledger: ledgerPath, articleId: "art-1" })).ok,
      true,
    );
    const badTo = await runLedgerStatus({
      title: "社区早市价格透明之后，老周三个月多赚一倍",
      to: "瞎写状态",
      ledger: ledgerPath,
    });
    assert.equal(badTo.code, "INVALID_INPUT");
    assert.equal(
      (
        await runLedgerStatus({
          title: "社区早市价格透明之后，老周三个月多赚一倍",
          to: "已发",
          ledger: ledgerPath,
          articleId: "art-1",
        })
      ).ok,
      true,
    );
    const existingCsv = await fs.readFile(ledgerPath, "utf8");
    const csvLines = existingCsv.trimEnd().split(/\r?\n/);
    await fs.writeFile(
      ledgerPath,
      `${csvLines[0]}\r\n${csvLines[1]}\r\n${csvLines[1]}\r\n`,
      "utf8",
    );
    const dupImport = await runMetricsImport({
      articleId: "art-1",
      ledger: ledgerPath,
      metricsJson: JSON.stringify([{ 日期: "2026-04-01", 展现: "100" }]),
    });
    assert.equal(dupImport.code, "INVALID_INPUT");

    // 3. 内存 QA 返回完整 items/ai_traces/t1/t2/budget；微头条不误扫描未发主标题
    const memQa = await bridge.qa({
      text: "# 标题\n\n老李头早起去菜场买了三斤豆腐，花了九块钱。\n\n老板笑着抹掉零头，你怎么看。",
      mode: "micro",
    });
    assert.equal(memQa.ok, true);
    assert.ok(Array.isArray(memQa.items) && memQa.items.length === 6);
    assert.ok(Array.isArray(memQa.ai_traces));

    // 同 articleId 记录自比对排除，不自我误报撞题
    const selfQa = await bridge.qa({
      text: "# 标题不同了也能排除自己\n\n老陈早起赶集买了二十斤米，花了九十块钱。\n\n你觉得划算吗？",
      card: cardPath,
      ledger: ledgerPath,
      articleId: "art-1",
    });
    assert.equal(
      (selfQa.warnings ?? []).some((w) => w.includes("同赛道同日互斥")),
      false,
    );

    // 4. 微头条多路择优偏好无 # 标题的纯文本候选
    const microPicked = selectBestDraftCandidate(
      [
        "# 带了标题\n\n这是错误格式。",
        "凌晨五点，老陈把保温桶拎进驿站。\n\n" + "货架还空着。".repeat(25) + "\n\n换了你敢干吗？",
      ],
      "忽略",
      { openingStyle: "直球", endingStyle: "提问", sections: [] },
      { isMicro: true },
    );
    assert.equal(microPicked.index, 1);

    // 5. Wave 2 QA 精度修复：人名间隔号、客观 AI 词汇、32字平滑、细节上限突破 82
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
    assert.equal(translitQa.ok, true, JSON.stringify(translitQa));
    const compOf = (qa) => qa.items.find((it) => it.key === "compliance")?.score ?? -1;
    assert.equal(compOf(translitQa), 100, JSON.stringify(translitQa.warnings));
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

    const openers = [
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
    ];
    const longSentenceBody = openers
      .map(
        (prefix) =>
          `${prefix}陈叔从北门出发去早市挑菜再顺路核对自家账本一共花了三十三块钱还算清白。`,
      )
      .join("\n\n");
    const cliffQa = await bridge.qa({ text: longSentenceBody, mode: "micro" });
    assert.equal(cliffQa.ok, true, JSON.stringify(cliffQa));
    const readScore = cliffQa.items.find((it) => it.key === "read")?.score ?? 0;
    assert.ok(readScore >= 85, `33-char avg should smoothly taper, got ${readScore}`);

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
    const detailScore = richDetail.items.find((it) => it.key === "detail")?.score ?? 0;
    assert.ok(detailScore > 82, `rich detail should break past 82 ceiling, got ${detailScore}`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
