import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createLockService } from "@zhizhang/core/lock";
import { executeTool } from "@zhizhang/core/tool";
import {
  FIXED_DELIVERY_ENDING,
  createArticle,
  toutiaoModule,
  transitionArticleStatus,
  writeDeliverySheet,
} from "@zhizhang/toutiao";
import { dispatchWorkbenchCommand } from "../../../apps/desktop/src/main/commands.js";
import {
  listArticleRowsCommand,
  readDraftCommand,
  saveDraftCommand,
} from "../../../packages/toutiao/src/commands/article.js";
import { createRulesBridge } from "../../../packages/toutiao/src/rules/index.js";
import { parseCsvRows } from "../../../packages/toutiao/src/rules/csv.js";
import {
  readLedgerFile,
  runLedgerStatus,
  runMetricsImport,
} from "../../../packages/toutiao/src/rules/ledger-store.js";
import { createFakeClock } from "../../support/clock.mjs";
import { closeAllPooledDbs, withTempDir } from "../../support/fixtures.mjs";
import { createTestCommandContext, createTestToolContext } from "../../support/harness.mjs";

async function treeHash(dir) {
  closeAllPooledDbs();
  const hash = createHash("sha256");
  async function walk(current) {
    for (const entry of (await fs.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else hash.update(`${path.relative(dir, full)}\n`).update(await fs.readFile(full));
    }
  }
  await walk(dir);
  return hash.digest("hex");
}

test("toutiao ledgerAdd/Show/Status（含自定义列保留、公式转义与重复拦截）及 metricsImport 闭环", async () => {
  const bridge = createRulesBridge();
  await withTempDir("zz-tt-ledger-", async (dir) => {
    const ledgerPath = path.join(dir, "ledger.csv");
    const card1Path = path.join(dir, "card-1.json");
    const card2Path = path.join(dir, "card-2.json");
    await fs.writeFile(
      card1Path,
      JSON.stringify({
        体裁: "短图文",
        内容线: "资讯线",
        主驱动: "账本型",
        母体: "数字反差式",
        开头式: "事实落点",
        结尾式: "留个具体问题",
        主标题: "社区食堂把菜价降到十二块，三个月后老板算出了新账",
      }),
      "utf8",
    );
    await fs.writeFile(
      card2Path,
      JSON.stringify({
        体裁: "短图文",
        内容线: "资讯线",
        主驱动: "账本型",
        母体: "数字反差式",
        开头式: "事实落点",
        结尾式: "留个具体问题",
        主标题: "=SUM(A1:A2)防注入测试",
      }),
      "utf8",
    );

    // 只读 ledgerShow 不建目录
    const missingLedger = await bridge.ledgerShow({
      ledger: path.join(dir, "absent", "ledger.csv"),
      last: 5,
    });
    assert.equal(missingLedger.ok, true);
    assert.equal(missingLedger.total, 0);

    const badStatus = await bridge.ledgerAdd({
      card: card1Path,
      ledger: ledgerPath,
      articleId: "art-1",
      status: "非法状态",
    });
    assert.equal(badStatus.code, "INVALID_INPUT");

    assert.equal(
      (
        await bridge.ledgerAdd({
          card: card1Path,
          ledger: ledgerPath,
          articleId: "art-1",
          status: "已验收",
          date: "2026-03-01",
        })
      ).ok,
      true,
    );
    assert.equal(
      (
        await bridge.ledgerAdd({
          card: card2Path,
          ledger: ledgerPath,
          articleId: "art-2",
          status: "已验收",
          date: "2026-03-02",
        })
      ).ok,
      true,
    );

    const shown = await bridge.ledgerShow({ ledger: ledgerPath, last: 5 });
    assert.equal(shown.total, 2);
    assert.ok((await fs.readFile(ledgerPath, "utf8")).includes("'=SUM(A1:A2)"));
    assert.equal(shown.rows[1]["主标题"], "=SUM(A1:A2)防注入测试");

    const statusRes = await bridge.ledgerStatus({
      title: "社区食堂把菜价降到十二块，三个月后老板算出了新账",
      to: "已发",
      ledger: ledgerPath,
      articleId: "art-1",
    });
    assert.equal(statusRes.row?.["状态"], "已发");

    const importRes = await bridge.metricsImport({
      articleId: "art-1",
      ledger: ledgerPath,
      metricsJson: JSON.stringify([{ 日期: "2026-03-05", 展现: "12000", 阅读: "1800" }]),
    });
    assert.equal(importRes.row?.["阅读"], "1800");

    // 自定义列保留
    const existingRows = parseCsvRows(await fs.readFile(ledgerPath, "utf8"));
    existingRows[0].push("自定义备注");
    existingRows[1].push("保留列值");
    existingRows[2].push("另一行值");
    await fs.writeFile(ledgerPath, existingRows.map((r) => r.join(",")).join("\n") + "\n", "utf8");
    await bridge.ledgerStatus({ articleId: "art-2", to: "已发", ledger: ledgerPath });
    const afterRows = parseCsvRows(await fs.readFile(ledgerPath, "utf8"));
    assert.ok(afterRows[0].includes("自定义备注"));
    assert.ok(afterRows[1].includes("保留列值"));

    // 同 articleId 记录自比对排除，不自我误报撞题
    const goodDraft = path.join(dir, "good.md");
    await fs.writeFile(
      goodDraft,
      [
        "# 社区食堂把菜价降到十二块，三个月后老板算出了新账",
        "",
        "2026年3月，杭州拱墅区一家社区食堂贴出新账单：两荤一素12元，老人再减2元。三个月后日均客流从140人涨到380人。",
        "",
        "## 这笔账怎么算出来的",
        "",
        "老板老周没靠补贴硬扛，每天早市六点半前收尾货单斤省1.4元，后厨精简每月人工省下6500元，午市错峰开窗让周转翻了一倍。",
        "",
        "## 普通人能看懂的门道",
        "",
        "老社区最认确定性：明码标价、分量不缩水、天天开灯。把饭菜做踏实，回头客会替你省下所有推广费。",
        "",
        "你家附近也有这种小店吗？欢迎在评论区聊聊。",
      ].join("\n"),
      "utf8",
    );
    const selfQa = await bridge.qa({
      file: goodDraft,
      card: card1Path,
      ledger: ledgerPath,
      mode: "short",
      articleId: "art-1",
    });
    assert.equal(selfQa.ok, true);
    assert.equal(
      (selfQa.warnings ?? []).some((w) => w.includes("同赛道同日互斥")),
      false,
    );

    // 非法 csv 校验与表头公式列往返
    const badLedger = path.join(dir, "bad.csv");
    await fs.writeFile(badLedger, "日期,标题\n2026-12-01,测试,多余列\n", "utf8");
    await assert.rejects(() => readLedgerFile(badLedger), /不一致/);
    await fs.writeFile(badLedger, "日期,标题\n2026-12-01\n", "utf8");
    await assert.rejects(() => readLedgerFile(badLedger), /不一致/);
    await fs.writeFile(badLedger, "日期,日期\n2026-12-01,x\n", "utf8");
    await assert.rejects(() => readLedgerFile(badLedger), /重复列名/);

    const formulaLedger = path.join(dir, "formula.csv");
    await fs.writeFile(
      formulaLedger,
      "日期,主标题,体裁,主驱动,状态,=HYPERLINK\n2026-12-01,测,短图文,实用型,已验收,正常值\n",
      "utf8",
    );
    const updated = await runLedgerStatus({ ledger: formulaLedger, title: "测", to: "已发" });
    assert.equal(updated.ok, true);
    assert.match(await fs.readFile(formulaLedger, "utf8"), /'=HYPERLINK/);
    const roundTripped = await readLedgerFile(formulaLedger);
    assert.equal(roundTripped[0]["=HYPERLINK"], "正常值");
    assert.equal(roundTripped[0]["状态"], "已发");

    // 重复 articleId 拦截 metricsImport
    const csvLines = (await fs.readFile(ledgerPath, "utf8")).trimEnd().split(/\r?\n/);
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
  });
});

test("toutiao writeDeliverySheet 幂等、listArticleRows 与草稿状态流转回退", async () => {
  await withTempDir("zhizhang-delivery-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const articleDir = path.join(dir, "tt-001");
    await createArticle(
      articleDir,
      {
        id: "tt-001",
        genre: "短图文",
        driver: "账本型",
        rulesVersion: "4.0.0",
        nowIso: clock.iso(),
      },
      lock,
    );
    await transitionArticleStatus(articleDir, "待验收", clock.iso(), lock);
    await transitionArticleStatus(articleDir, "已验收", clock.iso(), lock);

    const deliveryPath = await writeDeliverySheet(
      articleDir,
      "标题",
      `正文内容。\n\n${FIXED_DELIVERY_ENDING}`,
      clock.iso(),
      lock,
    );
    const content = await fs.readFile(deliveryPath, "utf8");
    assert.equal(content.split(FIXED_DELIVERY_ENDING).length - 1, 1);

    await fs.writeFile(
      path.join(articleDir, "qa-report.json"),
      JSON.stringify({ overall: 89 }),
      "utf8",
    );
    const { rows } = await listArticleRowsCommand(dir);
    assert.equal(rows[0].qaScore, 89);
    rows[0].qaScore = 1;
    const preview = async () => (await listArticleRowsCommand(dir)).rows[0];
    assert.equal((await preview()).qaScore, 89);
    const report = path.join(articleDir, "qa-report.json");
    await fs.writeFile(report + ".tmp", JSON.stringify({ overall: 91 }));
    await fs.rename(report + ".tmp", report);
    assert.equal((await preview()).qaScore, 91);
    await fs.unlink(report);
    assert.equal((await preview()).qaScore, undefined);
    const articleDir2 = path.join(dir, "tt-002");
    await createArticle(
      articleDir2,
      {
        id: "tt-002",
        genre: "短图文",
        driver: "账本型",
        rulesVersion: "4.0.0",
        nowIso: clock.iso(),
      },
      lock,
    );
    const secondPreview = async () =>
      (await listArticleRowsCommand(dir)).rows.find((row) => row.id === "tt-002");
    const cardFile = path.join(articleDir2, "card.json");
    await fs.writeFile(cardFile, JSON.stringify({ 主标题: "春日" }));
    assert.equal((await secondPreview()).title, "春日");
    await fs.writeFile(cardFile, JSON.stringify({ 主标题: "秋日" }));
    assert.equal((await secondPreview()).title, "秋日");

    await fs.unlink(cardFile);
    const stageTool = toutiaoModule
      .tools("drafter", { mode: "toutiao", path: articleDir2 })
      .find((t) => t.name === "tt_draft_stage");
    assert.ok(stageTool);
    const failStage = await executeTool(
      stageTool,
      {
        title: "无门禁通过的极短标题",
        body: "这是一段明显字数不够且没有数据与引语支撑的测试草稿，应当无法通过头条六维质检门禁，仅用来验证状态不会发生流转。".repeat(
          2,
        ),
      },
      { lock, clock },
    );
    assert.equal(failStage.ok, true);
    assert.equal(failStage.qa.passed, false);
    const metaAfterFail = JSON.parse(
      await fs.readFile(path.join(articleDir2, "meta.json"), "utf8"),
    );
    assert.equal(metaAfterFail.status, "初稿待改");

    await transitionArticleStatus(articleDir2, "待验收", clock.iso(), lock);
    await transitionArticleStatus(articleDir2, "已验收", clock.iso(), lock);
    await assert.rejects(saveDraftCommand({ articleDir: articleDir2, body: "未带版本" }, lock), {
      code: "input.invalid",
    });
    await saveDraftCommand(
      {
        articleDir: articleDir2,
        revision: (await readDraftCommand(articleDir2)).revision,
        title: "2026年养老金调整：3类人群每月多领180元，账单明细说清",
        body: [
          "2026 年 3 月起，多地人社局公布新一轮城乡居民养老保险调整细则。据张先生反映：“去年每月到账 310 元，今年加上高龄补贴后达到 490 元，涨幅超过 58%。”",
          "按人社部门 12 个地区抽样统计，2025 至 2026 年度基础养老金平均上调 20 元至 45 元不等，缴费年限超过 15 年的参保人每多缴一年每月再加 3 元至 6 元。",
          "具体怎么算？第一笔是各地财政统筹的基础养老金（占比 68%），第二笔是个人账户积累除以 139 个计发月数（平均每月多领 120 元），第三笔是 70 岁以上高龄倾斜补贴。",
          "李阿姨拿着存折核对了三次：“以前总怕算不清账，现在每季度明细直接发到手机上，买菜水电心里有底了。”专家建议缴费满 15 年仍可按较高档续缴。",
          "对照你家里的存折，今年这三笔钱到账了吗？欢迎在评论区留下你所在的城市和实发金额。",
        ].join("\n\n"),
      },
      lock,
    );
    const metaAfterSave = JSON.parse(
      await fs.readFile(path.join(articleDir2, "meta.json"), "utf8"),
    );
    assert.equal(metaAfterSave.status, "初稿待改");
  });
});

test("头条 7 个正交原子工具：只读工具忽略 -alt- 零改动、质检返工与沙箱暂存", async () => {
  await withTempDir("zz-tt-tools-", async (dir) => {
    const clock = createFakeClock();
    const toutiaoRoot = path.join(dir, "头条");
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const cmdCtx = createTestCommandContext(dir, { clock });
    const { articleDir } = await dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: { root: toutiaoRoot, genre: "短图文", driver: "账本型" },
      },
      cmdCtx,
    );
    await dispatchWorkbenchCommand(
      {
        command: "toutiao.source.register",
        input: {
          articleDir,
          sourceId: "s1",
          kind: "paste",
          content: "社区菜摊更换双面读数电子秤，买菜居民一眼看清克重和单价。",
        },
      },
      cmdCtx,
    );
    await fs.writeFile(path.join(articleDir, "drafts", "rev-001.md"), "# 标题\n\n正文", "utf8");
    await fs.writeFile(
      path.join(articleDir, "drafts", "rev-002-alt-1.md"),
      "# 备选草稿\n\n不应被当成主稿",
      "utf8",
    );

    const tools = toutiaoModule.tools("lead", { mode: "toutiao", path: articleDir });
    const byName = (name) => tools.find((t) => t.name === name);
    const toolCtx = createTestToolContext(dir, { clock, lock: cmdCtx.locks });
    const before = await treeHash(articleDir);

    assert.equal(
      (await executeTool(byName("tt_read"), { scope: "status" }, toolCtx)).status,
      "初稿待改",
    );
    assert.equal(
      (await executeTool(byName("tt_read"), { scope: "draft" }, toolCtx)).file,
      "rev-001.md",
    );
    assert.equal(
      (await executeTool(byName("tt_read"), { scope: "sources" }, toolCtx)).sources.length,
      1,
    );
    assert.match(
      (await executeTool(byName("tt_read"), { scope: "source", sourceId: "s1" }, toolCtx)).text,
      /双面读数电子秤/,
    );
    assert.equal((await executeTool(byName("tt_search_ledger"), {}, toolCtx)).ok, true);
    const badQa = await executeTool(
      byName("tt_quality_gate"),
      {
        scope: "full",
        text: "# 稳赚不赔的内幕消息来了\n\n我是AI助手，今天教你保本高收益躺赚秘诀。",
      },
      toolCtx,
    );
    assert.equal(badQa.ok, true);
    assert.equal(badQa.qa.passed, false);
    assert.equal(await treeHash(articleDir), before);

    const staged = await executeTool(
      byName("tt_draft_stage"),
      {
        title: "小区菜摊换了双面秤，街坊买菜更安心",
        body: "# 小区菜摊换了双面秤，街坊买菜更安心\n\n今天早上去小区门口买菜，发现老周菜摊换了双面读数电子秤，单价和克重面向顾客亮得明明白白。\n\n——AI 到此止步。是否采用、何时发布由你决定。",
      },
      toolCtx,
    );
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.ok(staged.file);
  });
});

test("tt_plan_stage 与 tt_draft_stage 交稿锁/交稿态/标题矩阵校验及已验收回退，台账命令共享 LockService", async () => {
  await withTempDir("zz-tt-p1-", async (dir) => {
    const clock = createFakeClock();
    const toutiaoRoot = path.join(dir, "头条");
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const cmdCtx = createTestCommandContext(dir, { clock });

    const lockWriteCalls = [];
    const origWrite = cmdCtx.locks.write.bind(cmdCtx.locks);
    cmdCtx.locks.write = (resource, fn, opts) => {
      lockWriteCalls.push(resource);
      return origWrite(resource, fn, opts);
    };

    const { articleDir } = await dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: { root: toutiaoRoot, genre: "短图文", driver: "账本型" },
      },
      cmdCtx,
    );
    const tools = toutiaoModule.tools("lead", { mode: "toutiao", path: articleDir });
    const planTool = tools.find((t) => t.name === "tt_plan_stage");
    const draftTool = tools.find((t) => t.name === "tt_draft_stage");
    assert.ok(planTool && draftTool);
    const toolCtx = createTestToolContext(dir, { clock, lock: cmdCtx.locks });

    const validCard = {
      体裁: "短图文",
      内容线: "资讯线",
      主驱动: "账本型",
      母体: "数字反差式",
      开头式: "事实落点",
      结尾式: "留个具体问题",
      主标题: "社区食堂把菜价降到十二块，三个月后老板算出了新账",
    };
    const validTitles = [
      { text: "社区食堂降价到十二块，三个月后反倒多赚了", motif: "数字反差式" },
      { text: "两荤一素十二块，社区食堂靠什么做到天天排队", motif: "疑问悬念式" },
      { text: "杭州老社区食堂改账单：省下推广费全给街坊", motif: "细节特写式" },
      { text: "十二块一顿饭还能稳赚，老周公开后厨三笔账", motif: "账本拆解式" },
      { text: "别再猜社区食堂亏不亏，三个月客流账说明白", motif: "纠偏揭秘式" },
    ];

    // 1. 标题矩阵不合规：不写 titles.json 也不写 card.json，返回 saved: false
    const badMatrix = await executeTool(
      planTool,
      {
        card: validCard,
        titles: [{ text: "只有一条标题不够五条", motif: "数字反差式" }],
      },
      toolCtx,
    );
    assert.equal(badMatrix.ok, true);
    assert.equal(badMatrix.saved, false);
    assert.equal(badMatrix.titleMatrixCheck?.ok, false);
    await assert.rejects(() => fs.stat(path.join(articleDir, "titles.json")));
    await assert.rejects(() => fs.stat(path.join(articleDir, "card.json")));

    // 2. 存在未处理交稿日志时，tt_plan_stage 与 tt_draft_stage 均拦截 storage.conflict
    await fs.mkdir(path.join(articleDir, ".journal"), { recursive: true });
    await fs.writeFile(path.join(articleDir, ".journal", "delivery.json"), "{}", "utf8");
    const blockedPlan = await executeTool(
      planTool,
      { card: validCard, titles: validTitles },
      toolCtx,
    );
    assert.equal(blockedPlan.ok, false);
    assert.equal(blockedPlan.code, "storage.conflict");
    const blockedDraft = await executeTool(
      draftTool,
      {
        title: validCard["主标题"],
        body: "测试正文内容超过五十个字以通过参数长度校验，用于验证存在未完结交稿日志时不会写入新草稿文件，并且不会绕过交稿锁检查。",
      },
      toolCtx,
    );
    assert.equal(blockedDraft.ok, false);
    assert.equal(blockedDraft.code, "storage.conflict");
    await fs.unlink(path.join(articleDir, ".journal", "delivery.json"));

    // 3. 已验收文章经 tt_plan_stage 改动立项卡后自动退回初稿待改并清空 acceptedRevision
    await transitionArticleStatus(articleDir, "待验收", clock.iso(), cmdCtx.locks);
    await transitionArticleStatus(articleDir, "已验收", clock.iso(), cmdCtx.locks, {
      acceptedRevision: "snap-accepted-1",
    });
    const okPlan = await executeTool(planTool, { card: validCard, titles: validTitles }, toolCtx);
    assert.equal(okPlan.ok, true);
    assert.equal(okPlan.saved, true);
    const metaAfterPlan = JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8"));
    assert.equal(metaAfterPlan.status, "初稿待改");
    assert.equal(metaAfterPlan.acceptedRevision, undefined);
    assert.equal(metaAfterPlan.chosenTitle, validCard["主标题"]);

    // 4. tt_draft_stage 写新稿后若原为已验收则退回初稿待改并清空 acceptedRevision
    await transitionArticleStatus(articleDir, "待验收", clock.iso(), cmdCtx.locks);
    await transitionArticleStatus(articleDir, "已验收", clock.iso(), cmdCtx.locks, {
      acceptedRevision: "snap-accepted-2",
    });
    const draftAfterAccept = await executeTool(
      draftTool,
      {
        title: validCard["主标题"],
        body: "2026年3月，杭州拱墅区社区食堂重新公开了成本明细，两荤一素十二元，老人再减两元，三个月后日均客流涨到三百八十人。",
      },
      toolCtx,
    );
    assert.equal(draftAfterAccept.ok, true);
    const metaAfterDraft = JSON.parse(
      await fs.readFile(path.join(articleDir, "meta.json"), "utf8"),
    );
    assert.equal(metaAfterDraft.status, "初稿待改");
    assert.equal(metaAfterDraft.acceptedRevision, undefined);

    // 5. 已交稿文章禁止 tt_plan_stage 与 tt_draft_stage
    await transitionArticleStatus(articleDir, "待验收", clock.iso(), cmdCtx.locks);
    await transitionArticleStatus(articleDir, "已验收", clock.iso(), cmdCtx.locks);
    await writeDeliverySheet(
      articleDir,
      validCard["主标题"],
      "正文内容",
      clock.iso(),
      cmdCtx.locks,
    );
    const deliveredPlan = await executeTool(planTool, { card: validCard }, toolCtx);
    assert.equal(deliveredPlan.ok, false);
    assert.equal(deliveredPlan.code, "gate.denied");
    const deliveredDraft = await executeTool(
      draftTool,
      {
        title: validCard["主标题"],
        body: "这是一段超过五十个字的测试正文内容，用于确认文章在正式交稿锁定之后 tt_draft_stage 会直接拒绝写入任何新草稿文件。",
      },
      toolCtx,
    );
    assert.equal(deliveredDraft.ok, false);
    assert.equal(deliveredDraft.code, "gate.denied");

    // 6. commands-toutiao.ts 台账写命令全部透传 ctx.locks（共享 ledger 锁）
    const ledgerPath = path.join(toutiaoRoot, "ledger.csv");
    const cardPath = path.join(articleDir, "card.json");
    lockWriteCalls.length = 0;
    await dispatchWorkbenchCommand(
      {
        command: "toutiao.ledger.add",
        input: {
          cardPath,
          ledgerPath,
          articleId: "tt-lock-1",
          status: "已验收",
          date: "2026-03-01",
        },
      },
      cmdCtx,
    );
    await dispatchWorkbenchCommand(
      {
        command: "toutiao.ledger.status",
        input: { title: validCard["主标题"], to: "已发", ledgerPath, articleId: "tt-lock-1" },
      },
      cmdCtx,
    );
    await dispatchWorkbenchCommand(
      {
        command: "toutiao.metrics.import",
        input: {
          articleId: "tt-lock-1",
          ledgerPath,
          metricsJson: JSON.stringify([{ 日期: "2026-03-05", 展现: "5000", 阅读: "900" }]),
        },
      },
      cmdCtx,
    );
    const ledgerShow = await dispatchWorkbenchCommand(
      { command: "toutiao.ledger.show", input: { ledgerPath, last: 5 } },
      cmdCtx,
    );
    assert.equal(ledgerShow.total, 1);
    const ledgerLockCalls = lockWriteCalls.filter(
      (r) => r.kind === "ledger" && path.resolve(r.path) === path.resolve(ledgerPath),
    );
    assert.equal(ledgerLockCalls.length, 3);
  });
});

test("头条已交稿→已发联动同步台账且保持锁定，tt_read 输出 deterministic recommendedTrack", async () => {
  await withTempDir("zz-tt-publish-", async (root) => {
    const cmdCtx = createTestCommandContext(root);
    const toutiaoRoot = cmdCtx.roots().toutiao;
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const created = await dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: {
          root: toutiaoRoot,
          genre: "长图文",
          driver: "故事型",
          title: "社区菜场老张的早市三十年账本",
        },
      },
      cmdCtx,
    );
    const articleDir = created.articleDir;
    const articleId = path.basename(articleDir);
    const cardPath = path.join(articleDir, "card.json");
    await fs.writeFile(
      cardPath,
      JSON.stringify({
        体裁: "长图文",
        内容线: "故事线",
        主驱动: "故事型",
        主标题: "社区菜场老张的早市三十年账本",
      }),
      "utf8",
    );

    // tt_read status & card 均返回 deterministic recommendedTrack === "story"
    const toolCtx = createTestToolContext(root, {
      role: "lead",
      target: { mode: "toutiao", path: articleDir },
      locks: cmdCtx.locks,
    });
    const tools = toutiaoModule.tools("lead", toolCtx.target);
    const readTool = tools.find((t) => t.name === "tt_read");
    const statusView = await executeTool(readTool, { scope: "status" }, toolCtx);
    assert.equal(statusView.recommendedTrack, "story");
    const cardView = await executeTool(readTool, { scope: "card" }, toolCtx);
    assert.equal(cardView.recommendedTrack, "story");

    // 流转至已交稿并登记台账，再经工作台命令执行 已交稿 → 已发
    await transitionArticleStatus(articleDir, "待验收", cmdCtx.clock.iso(), cmdCtx.locks);
    await transitionArticleStatus(articleDir, "已验收", cmdCtx.clock.iso(), cmdCtx.locks);
    const ledgerPath = path.join(toutiaoRoot, "ledger.csv");
    await dispatchWorkbenchCommand(
      {
        command: "toutiao.ledger.add",
        input: {
          cardPath,
          ledgerPath,
          articleId,
          status: "已交稿",
          date: "2026-04-01",
        },
      },
      cmdCtx,
    );
    await writeDeliverySheet(
      articleDir,
      "社区菜场老张的早市三十年账本",
      `清晨六点半老张拉开卷帘门。\n\n${FIXED_DELIVERY_ENDING}`,
      cmdCtx.clock.iso(),
      cmdCtx.locks,
    );
    const pub = await dispatchWorkbenchCommand(
      { command: "toutiao.article.transition", input: { articleDir, to: "已发" } },
      cmdCtx,
    );
    assert.equal(pub.status, "已发");

    // 台账状态应已联动更新为 已发
    const rows = await readLedgerFile(ledgerPath);
    assert.equal(rows[0]["状态"], "已发");

    // 已发文章继续保存草稿必须被 gate.denied 拦截
    await assert.rejects(
      () =>
        dispatchWorkbenchCommand(
          { command: "toutiao.draft.save", input: { articleDir, body: "已发后尝试改稿" } },
          cmdCtx,
        ),
      { code: "gate.denied" },
    );
  });
});
