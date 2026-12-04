import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { FIXED_DELIVERY_ENDING, createArticle, transitionArticleStatus, writeDeliverySheet } =
  await importTs("packages/toutiao/src/index.ts");
const { parseCsvRows } = await importTs("packages/toutiao/src/rules/csv.ts");

test("toutiao pure-TS limits、styles 与 checkCard 完整校验规则表与立项卡", async () => {
  const { createRulesBridge } = await importBundle("packages/toutiao/src/rules/bridge.ts");
  const bridge = createRulesBridge();

  const info = await bridge.limits();
  assert.equal(info.title_max, 34);
  assert.equal(info.pass_score, 84);
  assert.ok(info.drivers.includes("账本型"));
  assert.ok(info.lines.includes("资讯线"));

  const styles = await bridge.styles();
  assert.ok(styles.allOpenings.length >= 6);
  assert.ok(styles.allEndings.length >= 5);

  const dir = mkdtempSync(path.join(tmpdir(), "zz-card-"));
  try {
    const good = path.join(dir, "good.json");
    const bad = path.join(dir, "bad.json");
    writeFileSync(good, JSON.stringify({ 内容线: "资讯线", 主标题: "测试标题" }));
    writeFileSync(bad, JSON.stringify({ 主标题: 3 }));
    assert.deepEqual(await bridge.checkCard(good), { ok: true, errors: [] });
    const res = await bridge.checkCard(bad);
    assert.equal(res.ok, false);
    assert.match(res.errors.join(""), /主标题/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("toutiao pure-TS qa、ledgerAdd/Show/Status（含自定义列保留与只读）及 metricsImport 闭环", async () => {
  const { createRulesBridge } = await importBundle("packages/toutiao/src/rules/bridge.ts");
  const bridge = createRulesBridge();
  await withTempDir("zz-qa-ts-", async (dir) => {
    const ledgerPath = path.join(dir, "ledger.csv");
    const overlongDraft = path.join(dir, "overlong.md");
    await fs.writeFile(
      overlongDraft,
      `# ${"超长标题用来触发三十四字硬闸校验并且超出限制".repeat(2)}\n\n正文段落一，讲清事件经过和实际账目。2026年3月，一家社区门诊公开收费明细，平均单次花费下降35%。\n\n正文段落二，补充一线数据与对比，帮读者看懂省下的钱花在哪里。\n`,
      "utf8",
    );
    const failQa = await bridge.qa({ file: overlongDraft, mode: "short" });
    assert.equal(failQa.ok, true);
    assert.equal(failQa.passed, false);
    assert.ok(failQa.hard_gates.some((g) => g.includes("标题超过") || g.includes("34")));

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

    // Read-only ledgerShow before ledger exists must not create directories or fail
    const missingLedger = await bridge.ledgerShow({
      ledger: path.join(dir, "absent", "ledger.csv"),
      last: 5,
    });
    assert.equal(missingLedger.ok, true);
    assert.equal(missingLedger.total, 0);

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
    const csvRaw = await fs.readFile(ledgerPath, "utf8");
    assert.ok(csvRaw.includes("'=SUM(A1:A2)"));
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

    // Preserve extra custom CSV columns when updating ledger
    const existingRows = parseCsvRows(await fs.readFile(ledgerPath, "utf8"));
    existingRows[0].push("自定义备注");
    existingRows[1].push("保留列值");
    existingRows[2].push("另一行值");
    await fs.writeFile(ledgerPath, existingRows.map((r) => r.join(",")).join("\n") + "\n", "utf8");
    await bridge.ledgerStatus({ articleId: "art-2", to: "已发", ledger: ledgerPath });
    const afterRows = parseCsvRows(await fs.readFile(ledgerPath, "utf8"));
    assert.ok(afterRows[0].includes("自定义备注"));
    assert.ok(afterRows[1].includes("保留列值"));

    const goodDraft = path.join(dir, "good.md");
    await fs.writeFile(
      goodDraft,
      [
        "# 社区食堂把菜价降到十二块，三个月后老板算出了新账",
        "",
        "2026年3月，杭州拱墅区一家开在老小区门口的社区食堂贴出一张新账单：两荤一素12元，老人再减2元。大家本来以为撑不过两个月，结果三个月过去，日均客流从140人涨到380人。",
        "",
        "## 这笔账怎么算出来的",
        "",
        "老板老周没靠补贴硬扛，他先把最占成本的三项拆开算了一遍。第一是采购，附近三家菜场每天早市六点半前收尾货，按整筐拿价，单斤青菜能省1.4元；第二是人手，后厨从四个人改成三个人配半成品切配，每月人工省下6500元；第三是翻台，午市十一点到一点半错峰开窗，老人十一点先吃，上班族十二点来，桌面周转翻了一倍。",
        "",
        "## 普通人能看懂的门道",
        "",
        "很多街边小店总觉得涨价才能活，其实老社区最认的是确定性：明码标价、分量不缩水、天天开灯。你把饭菜做踏实，回头客就会替你省下所有推广费。",
        "",
        "你家附近也有这种越便宜越红火的小店吗？说说你最常点的那道菜。",
      ].join("\n"),
      "utf8",
    );

    const qaWithLedger = await bridge.qa({
      file: goodDraft,
      card: card1Path,
      ledger: ledgerPath,
      mode: "short",
      articleId: "art-3",
    });
    assert.equal(qaWithLedger.ok, true);
    assert.ok(typeof qaWithLedger.overall === "number" && qaWithLedger.overall > 0);
  });
});

test("toutiao S3 motifs read from table and writeDeliverySheet is idempotent", async () => {
  const { parseMotifsFromS3 } = await importBundle("packages/toutiao/src/domain/motifs.ts");
  const md = readFileSync("packages/toutiao/skills/tt-plan/references/s3-headline.md", "utf8");
  assert.deepEqual(
    parseMotifsFromS3(md).map((m) => m.name),
    ["数字反差", "身份点名", "悬念缺口", "原话现场", "时间坐标"],
  );

  await withTempDir("zhizhang-delivery-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const articleDir = path.join(dir, "tt-001");
    await createArticle(
      articleDir,
      { id: "tt-001", genre: "短图文", driver: "账本型", rulesVersion: "2.0", nowIso: clock.iso() },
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

    const { listArticleRowsCommand } = await importBundle(
      "packages/toutiao/src/commands/article.ts",
    );
    await fs.writeFile(
      path.join(articleDir, "qa-report.json"),
      JSON.stringify({ overall: 89 }),
      "utf8",
    );
    const { rows } = await listArticleRowsCommand(dir);
    assert.equal(rows[0].qaScore, 89);

    // Wave 2 regression: tt_draft_stage gate failure does not transition status; passing draft rolls back 已验收
    const articleDir2 = path.join(dir, "tt-002");
    await createArticle(
      articleDir2,
      { id: "tt-002", genre: "短图文", driver: "账本型", rulesVersion: "2.0", nowIso: clock.iso() },
      lock,
    );
    const { executeTool } = await importTs("packages/core/src/tool/index.ts");
    const { toutiaoTools } = await importTs("packages/toutiao/src/tools/index.ts");
    const tools = toutiaoTools("drafter", { mode: "toutiao", path: articleDir2 });
    const stageTool = tools.find((t) => t.name === "tt_draft_stage");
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
    assert.equal(metaAfterFail.status, "初稿待改", "门禁失败的草稿不应流转至待验收");

    await transitionArticleStatus(articleDir2, "待验收", clock.iso(), lock);
    await transitionArticleStatus(articleDir2, "已验收", clock.iso(), lock);
    const { saveDraftCommand } = await importBundle("packages/toutiao/src/commands/article.ts");
    await saveDraftCommand(
      {
        articleDir: articleDir2,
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
