import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { createFakeModelPort } from "../support/fake-port.mjs";
import { withTempDir } from "../support/fixtures.mjs";

const ROOT = process.cwd();
const desk = await importBundle("test/support/desktop-entry.ts");

function makeGateway(port, clock) {
  const bind = { connection: "fake", model: "fake-model" };
  return desk.createModelGateway(
    port,
    {
      globalConcurrency: 4,
      perRunConcurrency: 2,
      roles: {
        planner: bind,
        writer: bind,
        extractor: bind,
        reviewer: bind,
        polisher: bind,
        assistant: bind,
      },
    },
    clock,
  );
}

async function runPipe(def, target, request, { port, clock, profileId, profileRoots }) {
  const lock = desk.createLockService(clock);
  const ctx = await def.context(target, request, {
    clock,
    lock,
    ...(profileId ? { profileId } : {}),
    ...(profileRoots ? { profileRoots } : {}),
  });
  const now = clock.iso();
  const initial = {
    format: desk.FORMAT_VERSION,
    id: ctx.runId,
    kind: def.kind,
    target,
    request,
    state: "running",
    stateHistory: [{ state: "running", at: now }],
    steps: [],
    usage: { input: 0, cachedInput: 0, output: 0, cost: 0 },
    created: now,
    updated: now,
  };
  const record = await desk.executePipeline(
    def,
    initial,
    ctx,
    makeGateway(port, clock),
    clock,
    new AbortController().signal,
  );
  return { record, ctx, result: record.output };
}

test("runStreamStore 批量合并同帧增量、支持 1800 字尾截断与按 runId 精准清理", () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const queue = new Map();
  let nextId = 1;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    queue.delete(id);
  };
  const flushFrames = () => {
    const cbs = [...queue.values()];
    queue.clear();
    for (const cb of cbs) cb(0);
  };

  try {
    desk.clearRunStream();
    let notifications = 0;
    const unsub = desk.runStreamStore.subscribe(() => {
      notifications += 1;
    });

    desk.pushRunDelta("run-1", "draft", "第一段");
    desk.pushRunDelta("run-1", "draft", "第二段");
    assert.equal(notifications, 0, "同一帧内不应同步触发订阅者");
    flushFrames();
    assert.equal(notifications, 1, "同一帧多次增量应合并为单次状态提交");
    assert.equal(desk.runStreamStore.get().current?.text, "第一段第二段");

    // 超过 1800 字时仅保留末尾 1800 字
    desk.pushRunDelta("run-1", "draft", "甲".repeat(2000));
    flushFrames();
    assert.equal(desk.runStreamStore.get().current?.text.length, 1800);

    // 切换阶段应清空旧文本
    desk.pushRunDelta("run-1", "polish", "润色稿");
    flushFrames();
    assert.equal(desk.runStreamStore.get().current?.stageId, "polish");
    assert.equal(desk.runStreamStore.get().current?.text, "润色稿");

    // 其他 runId 的清理不应误伤当前 run-1
    desk.clearRunStream("run-other");
    assert.equal(desk.runStreamStore.get().current?.runId, "run-1");

    // 匹配 runId 应清除当前流式文本
    desk.clearRunStream("run-1");
    assert.equal(desk.runStreamStore.get().current, null);
    unsub();
  } finally {
    desk.clearRunStream();
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
  }
});

test("user-assets 支持用户自定义方法文件读写删、派生内置方案并拦截路径穿越", async () => {
  await withTempDir("zz-user-assets-", async (dir) => {
    const builtinDir = path.join(ROOT, "packages", "fanqie", "profiles");
    const saved = await desk.saveUserAssetFile(
      dir,
      "fanqie",
      "custom-a",
      "notes.md",
      "# 我的写作注记\n节奏紧凑。",
    );
    assert.ok(saved.endsWith("notes.md"));
    const read = await desk.readUserAssetFile(dir, "fanqie", "custom-a", "notes.md");
    assert.equal(read, "# 我的写作注记\n节奏紧凑。");

    const listed = await desk.listUserProfiles(dir, "fanqie");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, "custom-a");
    assert.deepEqual(listed[0].files, ["notes.md"]);

    const deleted = await desk.deleteUserAssetFile(dir, "fanqie", "custom-a", "notes.md");
    assert.equal(deleted, true);
    assert.equal(await desk.readUserAssetFile(dir, "fanqie", "custom-a", "notes.md"), undefined);

    const forked = await desk.forkBuiltinProfile(
      { builtinDir, userDir: dir },
      "fanqie",
      "default",
      "my-fork",
      "我的派生方案",
    );
    assert.equal(forked.id, "my-fork");
    assert.equal(forked.name, "我的派生方案");
    assert.ok(forked.files.includes("profile.json"));

    // 重复派生应报 storage.conflict
    await assert.rejects(
      desk.forkBuiltinProfile({ builtinDir, userDir: dir }, "fanqie", "default", "my-fork"),
      (err) => desk.isAppError(err) && err.code === "storage.conflict",
    );

    // 非法扩展名与路径穿越应报 input.invalid
    await assert.rejects(
      desk.saveUserAssetFile(dir, "fanqie", "custom-a", "evil.js", "alert(1)"),
      (err) => desk.isAppError(err) && err.code === "input.invalid",
    );
    await assert.rejects(
      desk.saveUserAssetFile(dir, "fanqie", "../escape", "notes.md", "bad"),
      (err) => desk.isAppError(err) && err.code === "input.invalid",
    );
  });
});

test("dissectPipeline 正向闭环：短文本一步拆书、原文引文核验、报告与卡片落盘且交付幂等", async () => {
  await withTempDir("zz-dissect-e2e-", async (dir) => {
    const libraryRoot = path.join(dir, "library");
    const sampleQuote = "雨点砸在旧铁皮棚顶上，林川把半截铜钥匙攥进掌心。";
    const sourceText = `# 第一章 雨夜来客\n\n${sampleQuote}\n\n门外传来三声轻叩，节奏不疾不徐，像在催促一笔拖了三年的债。\n`;
    await desk.fanqieCommands.importLibrarySource(libraryRoot, {
      id: "src-demo",
      title: "雨夜样章",
      content: sourceText,
    });

    const clock = createFakeClock();
    const port = createFakeModelPort(
      () => ({
        text: JSON.stringify({
          dimensions: ["开篇与期待", "节奏与钩子"],
          pacingNotes: "开篇直接落入动作与悬念。",
          observations: [
            {
              dimension: "开篇与期待",
              finding: "首句以环境声与物件动作定调",
              evidence: sampleQuote,
            },
          ],
          cards: [
            {
              id: "card-open-prop",
              title: "物件切入定调",
              category: "开篇",
              layer: "scene",
              dimension: "hook",
              pattern: "环境声 + 掌心关键道具 + 延迟揭示来者身份",
              steps: ["先写感官压迫", "再给关键信物特写", "用三声敲门引出旧债"],
              transfer: "换成任意封闭空间与旧信物即可复用",
              mustNotCopy: ["旧铁皮棚", "半截铜钥匙"],
              failWhen: "前文已充分交代来者身份时失效",
              example: sampleQuote,
              usage: "用于首章开篇 300 字建立悬念",
            },
          ],
          summary: "短样本拆解完成，提炼 1 张可迁移开篇技法卡。",
        }),
      }),
      { repeatLast: true },
    );

    const { record, ctx } = await runPipe(
      desk.dissectPipeline,
      { mode: "fanqie", path: libraryRoot },
      { libraryRoot, sourceId: "src-demo", title: "雨夜样章" },
      {
        clock,
        port,
        profileId: "default",
        profileRoots: { builtinDir: path.join(ROOT, "packages", "fanqie", "profiles") },
      },
    );

    assert.equal(record.state, "awaiting-author");
    assert.equal(record.delivery?.deliveredPaths.length, 3);

    const cardsJson = JSON.parse(
      await fs.readFile(path.join(libraryRoot, "analyses", "src-demo", "cards.json"), "utf8"),
    );
    const reportMd = await fs.readFile(
      path.join(libraryRoot, "analyses", "src-demo", "report.md"),
      "utf8",
    );
    assert.equal(cardsJson.length, 1);
    assert.equal(cardsJson[0].quoteStatus, "verified");
    assert.ok(reportMd.includes("物件切入定调"));

    // 幂等重放：相同 runId 再次交付不重复写盘
    const replayReceipt = await desk.dissectPipeline.deliver(
      {
        sourceId: "src-demo",
        title: "雨夜样章",
        plan: { dimensions: ["开篇与期待"] },
        analysis: { observations: [], pacingNotes: "" },
        cards: cardsJson,
        cardCount: 1,
        summary: "ok",
        sampling: {
          totalChars: sourceText.length,
          chapterCount: 1,
          sampledCount: 1,
          readScope: "full",
          hookSummary: "",
        },
        quoteAudit: { verified: 1, partial: 0, unverified: 0 },
      },
      ctx,
    );
    assert.deepEqual(replayReceipt.deliveredPaths, []);
  });
});

test("toutiao articlePipeline 支持微头条/故事型并在 QA 未达标时触发返工闭环", async () => {
  await withTempDir("zz-toutiao-micro-", async (dir) => {
    const clock = createFakeClock();
    const toutiaoRoot = path.join(dir, "头条");
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const cmdCtx = {
      clock,
      locks: desk.createLockService(clock),
      inside: (p) => path.resolve(p),
      roots: () => ({
        fanqie: path.join(dir, "长篇"),
        toutiao: toutiaoRoot,
        library: path.join(dir, "拆书库"),
      }),
      profiles: {
        builtin: (m) => path.join(ROOT, "packages", m, "profiles"),
        userDir: path.join(dir, "state", "profiles"),
      },
      workflow: { startAndWait: async () => assert.fail("not used") },
    };
    const { articleDir } = await desk.dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: { root: toutiaoRoot, genre: "微头条", driver: "故事型" },
      },
      cmdCtx,
    );
    await desk.dispatchWorkbenchCommand(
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
    const meta = JSON.parse(await fs.readFile(path.join(articleDir, "meta.json"), "utf8"));
    const profileDir = path.join(ROOT, "packages", "toutiao", "profiles", "default");
    const motifs = ["数字反差", "身份点名", "时间坐标"];
    const titles = [
      "小区菜摊换了双面秤，街坊买菜更安心",
      "老周菜摊换新秤后，大伙买菜少操心",
      "菜场门口这台双面秤，让斤两看得见",
      "买菜不怕短斤少两，老周换秤见人心",
      "街坊点赞的菜摊新变化，全在一台秤",
    ].map((text, i) => ({ text, motif: motifs[i % 3] }));

    const goodBody = [
      `# ${titles[0].text}`,
      "",
      "## 菜摊换新秤",
      "",
      "今天早上去小区门口买菜，发现老周菜摊换了双面读数电子秤。以前大伙买两斤青菜总担心缺斤少两，这回单价和克重面向顾客亮得明明白白，连抹零都打在小票上。",
      "",
      "隔壁王阿姨顺手称了一袋番茄，不多不少正好一斤二两，当场夸老周做生意敞亮。老周笑着说，街坊抬头不见低头见，秤准心稳，比吆喝十句都管用。",
      "",
      "## 小改动见人心",
      "",
      "短短半个月，原本爱去大超市的几位老人也常来老周摊前挑菜。大家图的不光是图省几毛钱，更是图个买得踏实、算得清白。",
      "",
      "你们小区门口的菜摊现在都换这种双面读数电子秤了吗，欢迎在评论区聊聊。",
    ].join("\n");

    let draftCalls = 0;
    const port = createFakeModelPort(
      (req) => {
        const tail = req.user.slice(-400);
        if (req.user.includes('"blueprint"') && req.user.includes('"title"')) {
          return {
            text: JSON.stringify({
              card: {
                主问题: "菜摊换双面秤带来什么变化",
                核心事实: ["社区菜摊更换双面读数电子秤"],
                读者: "社区日常买菜居民",
                内容线: "故事线",
                垂类: "民生生活",
              },
              title: { main: titles[0], alternatives: titles.slice(1) },
              blueprint: {
                openingStyle: "场景开头",
                endingStyle: "互动结尾",
                sections: [
                  { heading: "菜摊换新秤", question: "发生了什么变化", action: "举街坊实测" },
                  { heading: "小改动见人心", question: "为什么大家买账", action: "交代口碑变化" },
                ],
              },
            }),
          };
        }
        if (tail.includes('"claims"')) return { text: JSON.stringify({ claims: [] }) };
        draftCalls += 1;
        // 首稿故意过短触发 QA 不达标，验证返工/润色阶段自动补足
        return { text: draftCalls === 1 ? `# ${titles[0].text}\n\n太短了。` : goodBody };
      },
      { repeatLast: true },
    );

    const articlePipeline = desk.toutiaoModule.pipelines["toutiao.article"];
    assert.ok(articlePipeline);
    const { record } = await runPipe(
      articlePipeline,
      { mode: "toutiao", path: articleDir },
      {
        articleId: meta.id,
        genre: "微头条",
        driver: "故事型",
        profileDir,
        ledgerPath: path.join(toutiaoRoot, "ledger.csv"),
      },
      { clock, port },
    );

    assert.equal(record.state, "awaiting-author");
    const stepIds = record.steps.map((s) => s.id);
    assert.ok(draftCalls >= 2, `期望至少 2 次成稿/返工调用，实际 ${draftCalls}，steps=${stepIds}`);
    assert.ok(stepIds.some((id) => id.includes("polish")));
    assert.ok(record.delivery?.deliveredPaths.length > 0);
  });
});
