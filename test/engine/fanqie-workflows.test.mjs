import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createFakeClock } from "../support/clock.mjs";
import { createFakeModelPort } from "../support/fake-port.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { sha256 } = await importTs("packages/core/src/fs/index.ts");
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { createModelGateway } = await importTs("packages/core/src/model/index.ts");
const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { emptyUsage, executePipeline } = await importTs("packages/core/src/pipeline/index.ts");
const { createBibleStore } = await importTs("packages/fanqie/src/bible/index.ts");
const {
  bookPipeline,
  chapterPipeline,
  commands,
  ledgerPipeline,
  outlinePipeline,
  previewChapterContext,
  reviewPipeline,
  revisePipeline,
} = await importTs("packages/fanqie/src/index.ts");
const {
  acceptCandidate,
  createChapterFromOutline,
  createWork,
  finalizeChapter,
  listCandidates,
  readChapter,
  readWorkPlan,
  saveChapter,
  saveWorkPlan,
  updateWorkSettings,
} = commands;

function makeLongBody(seed, repeat = 60) {
  return Array.from(
    { length: repeat },
    (_, i) => `${seed}第${i + 1}段：林默稳住呼吸，目光紧盯着门外的身影。`,
  ).join("\n\n");
}

const FAKE_BEATS_JSON = JSON.stringify({
  scenes: [{ title: "主场景", goal: "推进冲突", conflict: "正面交锋", hook: "意外反转" }],
});

function makeGateway(port, clock) {
  return createModelGateway(
    port,
    {
      globalConcurrency: 4,
      perRunConcurrency: 4,
      roles: {
        writer: { connection: "c1", model: "m1" },
        reviewer: { connection: "c1", model: "m1" },
        editor: { connection: "c1", model: "m1" },
        judge: { connection: "c1", model: "m1" },
        planner: { connection: "c1", model: "m1" },
        archivist: { connection: "c1", model: "m1" },
      },
    },
    clock,
  );
}

function makeRunRecord(id, kind, target, request, nowIso) {
  return {
    format: FORMAT_VERSION,
    id,
    kind,
    target,
    request,
    state: "running",
    stateHistory: [{ to: "running", reason: "start", at: nowIso }],
    steps: [],
    usage: emptyUsage(),
    budget: { inputBudget: 12000, runBudget: 100000, moneyCap: 10 },
    created: nowIso,
    updated: nowIso,
  };
}

test("番茄整书规划将提案隔离在 plan/proposals/<runId>/，应用后才覆盖正式规划文件", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-book-plan-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    await fs.mkdir(path.join(dir, "plan"), { recursive: true });
    await fs.writeFile(
      path.join(dir, "plan", "card.json"),
      JSON.stringify({ format: FORMAT_VERSION, title: "旧书名" }),
      "utf8",
    );

    const port = createFakeModelPort([
      {
        text: JSON.stringify({
          card: {
            title: "云海闻铃",
            genre: "悬疑",
            pace: "slow",
            readerPromise: "每三章揭开一层百年沉案真容",
            hook: "雨夜铜铃自鸣",
            sellingPoints: ["悬疑", "民俗"],
            targetAudience: "男频悬疑读者",
          },
          foundation: {
            protagonist: {
              name: "沈砚",
              goal: "查明州府沉案",
              flaw: "过于谨慎",
              goldenFinger: "古铃辨煞",
            },
            antagonist: {
              name: "周判官",
              motivation: "掩盖州府旧档",
              response: "封锁证人并嫁祸外乡人",
            },
            worldview: "青崖州府雾气缭绕，古井藏有百年前封煞旧案",
            powerSystem: "听铃辨煞、以药镇灵",
            coreConflict: "镇妖失衡与旧案掩盖",
            locks: ["古铃一日最多鸣响三次", "州府大印不可离府"],
          },
        }),
      },
      {
        text: JSON.stringify({
          volumes: [
            {
              volume: 1,
              title: "雾起青崖",
              summary: "初遇异象",
              startChapter: 1,
              endChapter: 20,
              entryCondition: "州府发来加急公文逼迫验井",
              acts: [
                { title: "第一幕：铜铃初鸣", goal: "查清井口封条来历", escalation: "证人失踪" },
              ],
            },
          ],
        }),
      },
      {
        text: JSON.stringify({
          chapters: [
            {
              position: 1,
              title: "雨夜闻铃",
              synopsis: "引出古井异象",
              conflict: "神秘来客夜访",
              hook: "铜铃自鸣",
            },
          ],
        }),
      },
    ]);

    const target = { mode: "fanqie", path: dir };
    const req = { title: "云海闻铃", genre: "悬疑", premise: "民俗悬疑长篇", outlineCount: 1 };
    const ctx = await bookPipeline.context(target, req, { clock, lock });
    const record = makeRunRecord(ctx.runId, bookPipeline.kind, target, req, clock.iso());
    const res = await executePipeline(
      bookPipeline,
      record,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );

    assert.equal(res.state, "awaiting-author");
    assert.equal(port.calls.length, 3, "整书规划合并 concept 后应仅需 3 次模型调用");
    const oldCard = JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8"));
    assert.equal(oldCard.title, "旧书名");

    const proposalCard = JSON.parse(
      await fs.readFile(path.join(dir, "plan", "proposals", ctx.runId, "card.json"), "utf8"),
    );
    assert.equal(proposalCard.format, FORMAT_VERSION);
    assert.equal(proposalCard.title, "云海闻铃");
    assert.equal(proposalCard.pace, "slow");

    const freshCtx = { ...ctx, state: {} };
    await bookPipeline.apply(res, { adopt: true }, freshCtx);
    const appliedCard = JSON.parse(await fs.readFile(path.join(dir, "plan", "card.json"), "utf8"));
    assert.equal(appliedCard.title, "云海闻铃");
    assert.equal(appliedCard.pace, "slow");

    const appliedBible = await createBibleStore(lock, clock).read(dir);
    const worldview = appliedBible.entities.find((e) => e.id === "ent-worldview");
    assert.deepEqual(worldview?.locked, ["古铃一日最多鸣响三次", "州府大印不可离府"]);
    const antagonist = appliedBible.entities.find((e) => e.id === "ent-antagonist");
    assert.equal(antagonist?.name, "周判官");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("revisePipeline(mode=deai) 无 issues 时单轮输出去 AI 腔候选，不改正式章节且不冒充完整审读", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-deai-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-deai");
    await createWork(workPath, { id: "book-deai", title: "去腔测试", grade: "economy" }, lock);
    const originalBody = makeLongBody("原文内容", 60);
    await saveChapter(workPath, { chapterId: "C001", title: "雨夜开局", body: originalBody }, lock);

    const revisedBody = makeLongBody("去腔后的口语化改写", 60);
    const port = createFakeModelPort([{ text: `# 雨夜开局\n\n${revisedBody}\n<<<END>>>` }]);
    const gateway = makeGateway(port, clock);
    const target = { mode: "fanqie", path: workPath };
    const req = { chapterId: "C001", mode: "deai" };
    const ctx = await revisePipeline.context(target, req, { clock, lock });
    const rec = makeRunRecord(ctx.runId, revisePipeline.kind, target, req, clock.iso());

    const done = await executePipeline(
      revisePipeline,
      rec,
      ctx,
      gateway,
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.equal(port.calls.length, 1, "deai 专项模式应只走 1 轮模型调用");
    assert.ok(port.calls[0].user.includes("去 AI 腔"), "提示词应注入去 AI 腔专项指令");

    const official = await readChapter(workPath, "C001");
    assert.equal(official.body, originalBody);

    const metaRaw = await fs.readFile(
      path.join(workPath, "candidates", "C001", `${ctx.runId}.meta.json`),
      "utf8",
    );
    const meta = JSON.parse(metaRaw);
    assert.equal(meta.mode, "deai");
    assert.equal(meta.editorPass, false);
    assert.equal(meta.reviewPerformed, false);

    await updateWorkSettings(workPath, { requireEditorPass: true }, lock);
    const accepted = await acceptCandidate(
      workPath,
      { chapterId: "C001", candidateId: ctx.runId },
      lock,
    );
    assert.equal(accepted.meta.status, "drafted");
    assert.equal(accepted.meta.editorPass, false);
    await assert.rejects(
      () => finalizeChapter(workPath, { chapterId: "C001" }, lock),
      (err) => isAppError(err, "gate.denied"),
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("chapterPipeline(continueFromExisting) 空章报错，半章锁定前缀续写并在修订篡改时自动回退", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-cont-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-cont");
    await createWork(workPath, { id: "book-cont", title: "续写测试", grade: "economy" }, lock);
    const target = { mode: "fanqie", path: workPath };

    await saveChapter(workPath, { chapterId: "C001", title: "空章", body: "   " }, lock);
    const failPort = createFakeModelPort([]);
    const failCtx = await chapterPipeline.context(
      target,
      { chapterId: "C001", continueFromExisting: true, grade: "economy" },
      { clock, lock },
    );
    const failRec = makeRunRecord(
      failCtx.runId,
      chapterPipeline.kind,
      target,
      failCtx.request,
      clock.iso(),
    );
    await assert.rejects(
      () =>
        executePipeline(
          chapterPipeline,
          failRec,
          failCtx,
          makeGateway(failPort, clock),
          clock,
          new AbortController().signal,
        ),
      (err) => isAppError(err) && err.code === "input.invalid",
    );
    assert.equal(failPort.calls.length, 0);

    const prefix = makeLongBody("已写好的上半章前缀", 30);
    await saveChapter(workPath, { chapterId: "C001", title: "半章开篇", body: prefix }, lock);
    const tail = makeLongBody("无缝续写的下半章反转", 35);
    const okPort = createFakeModelPort([
      { text: FAKE_BEATS_JSON },
      { text: `# 半章开篇\n\n${tail}\n<<<END>>>` },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) },
    ]);
    const okCtx = await chapterPipeline.context(
      target,
      { chapterId: "C001", continueFromExisting: true, grade: "economy" },
      { clock, lock },
    );
    const okRec = makeRunRecord(
      okCtx.runId,
      chapterPipeline.kind,
      target,
      okCtx.request,
      clock.iso(),
    );
    const done = await executePipeline(
      chapterPipeline,
      okRec,
      okCtx,
      makeGateway(okPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.ok(okPort.calls[1].user.includes("半章断点续写"), "应注入半章断点续写锚点指令");

    const candMd = await fs.readFile(
      path.join(workPath, "candidates", "C001", `${okCtx.runId}.md`),
      "utf8",
    );
    assert.ok(candMd.includes("已写好的上半章前缀"), "候选稿必须保留原有前缀");
    assert.ok(candMd.includes("无缝续写的下半章反转"), "候选稿必须包含续写后半段");

    const tamperedBody = makeLongBody("被修订模型篡改后的整章", 65);
    const guardPort = createFakeModelPort([
      { text: FAKE_BEATS_JSON },
      { text: `# 半章开篇\n\n${tail}\n<<<END>>>` },
      {
        text: JSON.stringify({
          verdict: "revise",
          issues: [{ kind: "reader", quote: "反转", issue: "节奏偏慢", fix: "加快节奏" }],
          summary: "需要修订",
        }),
      },
      { text: `# 半章开篇\n\n${tamperedBody}\n<<<END>>>` },
    ]);
    clock.advance(1000);
    const guardCtx = await chapterPipeline.context(
      target,
      { chapterId: "C001", continueFromExisting: true, grade: "economy" },
      { clock, lock },
    );
    const guardRec = makeRunRecord(
      guardCtx.runId,
      chapterPipeline.kind,
      target,
      guardCtx.request,
      clock.iso(),
    );
    const guardDone = await executePipeline(
      chapterPipeline,
      guardRec,
      guardCtx,
      makeGateway(guardPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(guardDone.state, "awaiting-author");
    const guardCand = await fs.readFile(
      path.join(workPath, "candidates", "C001", `${guardCtx.runId}.md`),
      "utf8",
    );
    assert.ok(guardCand.includes("已写好的上半章前缀"), "修订篡改前缀后应回退保留原前缀");
    assert.ok(!guardCand.includes("被修订模型篡改后的整章"), "篡改前缀的修订稿不得落盘");
    const guardMeta = JSON.parse(
      await fs.readFile(
        path.join(workPath, "candidates", "C001", `${guardCtx.runId}.meta.json`),
        "utf8",
      ),
    );
    assert.equal(guardMeta.editorPass, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("多分支衍生 derivedFrom、下游过时告警与设定集三分类沉淀", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-lineage-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-lineage");
    await createWork(
      workPath,
      { id: "book-lineage", title: "多分支与沉淀测试", grade: "economy" },
      lock,
    );
    const target = { mode: "fanqie", path: workPath };

    await saveChapter(workPath, { chapterId: "C001", title: "第一章", body: "正式初稿" }, lock);
    const bodyA = makeLongBody("分支A独有剧情走向", 60);
    const bodyB = makeLongBody("分支B独有密室暗号", 60);
    const candDir1 = path.join(workPath, "candidates", "C001");
    await fs.mkdir(candDir1, { recursive: true });
    await fs.writeFile(path.join(candDir1, "cand-A.md"), `# 第一章A\n\n${bodyA}`, "utf8");
    await fs.writeFile(path.join(candDir1, "cand-B.md"), `# 第一章B\n\n${bodyB}`, "utf8");

    const c2Body = makeLongBody("承接分支B的第二章正文", 60);
    const port = createFakeModelPort([
      { text: FAKE_BEATS_JSON },
      { text: `# 第二章\n\n${c2Body}\n<<<END>>>` },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "通过" }) },
    ]);
    const ctx = await chapterPipeline.context(
      target,
      { chapterId: "C002", previousCandidateId: "cand-B", grade: "economy" },
      { clock, lock },
    );
    const rec = makeRunRecord(ctx.runId, chapterPipeline.kind, target, ctx.request, clock.iso());
    const done = await executePipeline(
      chapterPipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.ok(
      port.calls[1].user.includes("分支B独有密室暗号"),
      "L1 前文衔接（动态 suffix/user）应读入 cand-B 正文",
    );

    const c2Cands = await listCandidates(workPath, "C002");
    assert.equal(c2Cands.length, 1);
    assert.deepEqual(c2Cands[0].derivedFrom, {
      kind: "candidate",
      chapterId: "C001",
      candidateId: "cand-B",
      sourceHash: sha256(bodyB),
    });

    const acceptA = await acceptCandidate(
      workPath,
      { chapterId: "C001", candidateId: "cand-A" },
      lock,
    );
    assert.equal(acceptA.staleDownstreamCandidates.length, 1);
    assert.equal(acceptA.staleDownstreamCandidates[0].chapterId, "C002");
    assert.equal(acceptA.staleDownstreamCandidates[0].derivedFromCandidateId, "cand-B");

    const acceptB = await acceptCandidate(
      workPath,
      { chapterId: "C001", candidateId: "cand-B" },
      lock,
    );
    assert.equal(acceptB.staleDownstreamCandidates.length, 0);
    const c2CandsAfter = await listCandidates(workPath, "C002");
    assert.deepEqual(c2CandsAfter[0].derivedFrom, {
      kind: "drafted",
      chapterId: "C001",
      sourceHash: sha256(bodyB),
    });

    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const seedPending = await store.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-hero",
            kind: "character",
            name: "顾渊",
            aliases: ["阿渊"],
            summary: "初出茅庐",
            locked: ["左耳缺口"],
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-old",
            entity: "ent-hero",
            field: "当前困境",
            value: "身陷地牢",
            since: 1,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
      ],
      prov,
    );
    for (const item of seedPending) {
      await store.decide(workPath, item.id, "accept");
    }

    const triPending = await store.propose(
      workPath,
      [
        {
          type: "state.add",
          entry: {
            id: "st-resolved",
            entity: "ent-hero",
            field: "当前困境",
            value: "成功越狱",
            since: 3,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
        {
          type: "state.add",
          entry: {
            id: "st-longterm",
            entity: "ent-hero",
            field: "境界",
            value: "金丹初期",
            since: 3,
            mode: "replace",
            status: "planned",
            provenance: prov,
          },
        },
        {
          type: "entity.upsert",
          entity: {
            id: "ent-hero",
            kind: "character",
            name: "顾渊",
            aliases: ["顾剑首"],
            summary: "越狱后执掌青冥剑",
            locked: ["青冥剑主"],
            provenance: prov,
          },
        },
      ],
      prov,
      [
        { settlement: "resolve_short_term" },
        { settlement: "settle_long_term" },
        { settlement: "update_profile" },
      ],
    );

    assert.equal(triPending[0].settlement, "resolve_short_term");
    assert.equal(triPending[1].settlement, "settle_long_term");
    assert.equal(triPending[2].settlement, "update_profile");

    for (const item of triPending) {
      await store.decide(workPath, item.id, "accept");
    }

    const finalBible = await store.read(workPath);
    const oldState = finalBible.states.find((s) => s.id === "st-old");
    assert.equal(oldState?.until, 3, "resolve_short_term 应为旧状态封口 until=3");
    const longState = finalBible.states.find((s) => s.id === "st-longterm");
    assert.equal(longState?.status, "confirmed", "settle_long_term 应确认为 confirmed");
    const hero = finalBible.entities.find((e) => e.id === "ent-hero");
    assert.deepEqual(hero?.aliases, ["阿渊", "顾剑首"], "update_profile 应合并别名而非覆盖丢失");
    assert.deepEqual(hero?.locked, ["左耳缺口", "青冥剑主"], "update_profile 应合并锁定事实");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ledgerPipeline 在设定集空白时按章节号 C100 解析真实 position=100", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-ledger-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-ledger");
    await createWork(workPath, { id: "book-ledger", title: "记账章号测试" }, lock);
    await saveChapter(
      workPath,
      { chapterId: "C100", title: "第一百章 决战", body: "林默登上孤峰，剑指苍穹。" },
      lock,
    );
    const target = { mode: "fanqie", path: workPath };
    const port = createFakeModelPort([
      {
        text: JSON.stringify({
          deltas: [
            {
              quote: "林默登上孤峰，剑指苍穹。",
              kind: "state",
              targetId: "ent-lin",
              name: "林默",
              detail: "登上孤峰迎战",
              field: "位置",
              value: "孤峰",
            },
          ],
        }),
      },
    ]);
    const ctx = await ledgerPipeline.context(target, { chapterId: "C100" }, { clock, lock });
    const rec = makeRunRecord(ctx.runId, ledgerPipeline.kind, target, ctx.request, clock.iso());
    const done = await executePipeline(
      ledgerPipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    const bible = await createBibleStore(lock, clock).read(workPath);
    const stOp = bible.pending.find((p) => p.op.type === "state.add")?.op;
    assert.equal(stOp?.type, "state.add");
    assert.equal(stOp?.entry.since, 100);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("chapterPipeline 传入 brief.agreedBeats 跳过分场；golden=true 输出差异化多路线候选", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-routes-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-routes");
    await createWork(workPath, { id: "book-routes", title: "多路线测试", grade: "standard" }, lock);
    const target = { mode: "fanqie", path: workPath };

    const route0Body = makeLongBody("快爽强压路线正文", 60);
    const route1Body = makeLongBody("悬念暗线策略正文", 60);
    const port = createFakeModelPort([
      { text: `# 第一章 破局A\n\n${route0Body}\n<<<END>>>` },
      { text: `# 第一章 破局B\n\n${route1Body}\n<<<END>>>` },
      {
        text: JSON.stringify({
          bestIndex: 1,
          summaries: ["正面破局节奏猛", "反手设局钩子更强"],
          reason: "方案B张力更足",
        }),
      },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "逻辑顺畅" }) },
    ]);
    const req = {
      chapterId: "C001",
      grade: "standard",
      golden: "true",
      brief: {
        goal: "反客为主拿下主权",
        agreedBeats: ["正面发难：对手逼宫", "暗手反制：亮出底牌"],
      },
    };
    const ctx = await chapterPipeline.context(target, req, { clock, lock });
    const rec = makeRunRecord(ctx.runId, chapterPipeline.kind, target, req, clock.iso());
    const done = await executePipeline(
      chapterPipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.ok(
      done.steps.some((s) => s.id === "beats-from-brief"),
      "应由 brief 直接生成分场",
    );
    assert.ok(!done.steps.some((s) => s.id === "beats"), "不得额外调用模型分场");
    assert.equal(port.calls.length, 4, "2路起稿 + 1次多路线对比 + 1次合并审读 = 4次调用");
    assert.ok(port.calls[0].user.includes("快爽强压"), "路线0应注入快爽强压指令");
    assert.ok(port.calls[1].user.includes("悬念暗线"), "路线1应注入悬念暗线指令");

    const cands = await listCandidates(workPath, "C001");
    assert.equal(cands.length, 2, "通过硬闸的 2 套路线均应交付供作者切换");
    const primary = cands.find((c) => c.id === ctx.runId);
    const alt = cands.find((c) => c.id === `${ctx.runId}-r1`);
    assert.ok(primary && alt);
    assert.equal(primary.isPrimary, true);
    assert.equal(primary.routeGroup, ctx.runId);
    assert.equal(alt.routeGroup, ctx.runId);
    assert.equal(primary.routeLabel, "悬念暗线");
    assert.equal(alt.routeLabel, "快爽强压");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ledgerPipeline 同一次调用抽取 chapterSummary 与 handoff 并生成 chapter.record 待决项", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-ledger-handoff-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-handoff");
    await createWork(workPath, { id: "book-handoff", title: "交接记账测试" }, lock);
    await saveChapter(
      workPath,
      { chapterId: "C002", title: "第二章 雨夜封门", body: "林默合上铁门，将账本塞进暗格。" },
      lock,
    );
    const target = { mode: "fanqie", path: workPath };
    const port = createFakeModelPort([
      {
        text: JSON.stringify({
          chapterSummary: "林默锁死铁门并藏好账本，暂时稳住据点。",
          handoff: {
            ending: "林默合上铁门并藏好账本，门外传来逼近的脚步声。",
            positions: { 林默: "旧码头铁皮仓库" },
            hook: "门外脚步声逼近",
            emotion: "警觉紧绷",
          },
          deltas: [],
        }),
      },
    ]);
    const ctx = await ledgerPipeline.context(target, { chapterId: "C002" }, { clock, lock });
    const rec = makeRunRecord(ctx.runId, ledgerPipeline.kind, target, ctx.request, clock.iso());
    const done = await executePipeline(
      ledgerPipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.equal(port.calls.length, 1);
    const bible = await createBibleStore(lock, clock).read(workPath);
    const chItem = bible.pending.find((p) => p.op.type === "chapter.record");
    assert.ok(chItem, "应生成 chapter.record 待决项");
    assert.equal(chItem.located, true);
    assert.equal(chItem.op.record.position, 2);
    assert.equal(chItem.op.record.hook, "门外脚步声逼近");
    assert.equal(chItem.op.record.handoff.ending, "林默合上铁门并藏好账本，门外传来逼近的脚步声。");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("独立 reviewPipeline 与 revisePipeline 注入设定集连续性上下文，且修稿第 2 轮不夹带旧初稿", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-review-ctx-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-ctx");
    await createWork(workPath, { id: "book-ctx", title: "审修上下文测试", grade: "economy" }, lock);
    await fs.writeFile(
      path.join(workPath, "plan", "card.json"),
      JSON.stringify({
        format: FORMAT_VERSION,
        title: "审修上下文测试",
        genre: "悬疑",
        pace: "slow",
      }),
      "utf8",
    );
    const bibleStore = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const seeded = await bibleStore.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-lin",
            kind: "character",
            name: "林默",
            aliases: [],
            summary: "旧港巡夜人",
            locked: ["左袖暗袋藏铜匙"],
            provenance: prov,
          },
        },
        {
          type: "knowledge.set",
          row: {
            id: "k-1",
            fact: "码头总账藏在钟楼夹层",
            holder: "林默",
            level: "不知",
            since: 1,
          },
        },
      ],
      prov,
    );
    for (const item of seeded) await bibleStore.decide(workPath, item.id, "accept");

    const origBody = makeLongBody("初版旧正文标记Alpha", 60);
    await saveChapter(workPath, { chapterId: "C001", title: "钟楼雨夜", body: origBody }, lock);

    const profileRoots = { builtinDir: path.join(process.cwd(), "packages/fanqie/profiles") };
    const target = { mode: "fanqie", path: workPath };

    const reviewPort = createFakeModelPort([
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "知情边界完整" }) },
    ]);
    const reviewCtx = await reviewPipeline.context(
      target,
      { chapterId: "C001" },
      { clock, lock, profileId: "default", profileRoots },
    );
    const reviewRec = makeRunRecord(
      reviewCtx.runId,
      reviewPipeline.kind,
      target,
      reviewCtx.request,
      clock.iso(),
    );
    const reviewed = await executePipeline(
      reviewPipeline,
      reviewRec,
      reviewCtx,
      makeGateway(reviewPort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(reviewed.state, "awaiting-author");
    assert.ok(reviewPort.calls[0].user.includes("码头总账藏在钟楼夹层"), "独立审读应注入知情边界");
    assert.ok(reviewPort.calls[0].user.includes("旧港巡夜人"), "独立审读应注入命中实体");
    assert.ok(
      !reviewPort.calls[0].system.includes("番茄快爽与打脸文五项专属审改"),
      "慢燃档独立审读不应注入快爽打脸专属条款",
    );

    const rev1Body = makeLongBody("一轮修稿标记Beta", 60);
    const rev2Body = makeLongBody("二轮终稿标记Gamma", 60);
    const revisePort = createFakeModelPort([
      { text: `# 钟楼雨夜\n\n${rev1Body}\n<<<END>>>` },
      {
        text: JSON.stringify({
          verdict: "revise",
          issues: [
            { kind: "reader", quote: "一轮修稿标记Beta", issue: "节奏偏紧", fix: "放缓呼吸" },
          ],
          summary: "需二轮微调",
        }),
      },
      { text: `# 钟楼雨夜\n\n${rev2Body}\n<<<END>>>` },
      { text: JSON.stringify({ verdict: "pass", issues: [], summary: "复审通过" }) },
    ]);
    const reviseCtx = await revisePipeline.context(
      target,
      { chapterId: "C001", note: "强化悬疑氛围" },
      { clock, lock, profileId: "default", profileRoots },
    );
    const reviseRec = makeRunRecord(
      reviseCtx.runId,
      revisePipeline.kind,
      target,
      reviseCtx.request,
      clock.iso(),
    );
    const revised = await executePipeline(
      revisePipeline,
      reviseRec,
      reviseCtx,
      makeGateway(revisePort, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(revised.state, "awaiting-author");
    assert.equal(revisePort.calls.length, 4);
    assert.ok(revisePort.calls[0].user.includes("码头总账藏在钟楼夹层"), "独立修稿应注入知情边界");
    assert.ok(
      !revisePort.calls[2].system.includes("初版旧正文标记Alpha"),
      "修稿第 2 轮 system 不应残留旧初稿，避免新旧冲突",
    );
    assert.ok(
      revisePort.calls[2].user.includes("一轮修稿标记Beta"),
      "修稿第 2 轮 user 应基于第 1 轮最新稿件继续修订",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("outlinePipeline 按幕滚动生成章纲原子合并、createChapterFromOutline 一键建章与 previewChapterContext 零调用透视", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-outline-roll-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-outline");
    await createWork(
      workPath,
      { id: "book-outline", title: "三级纲要测试", grade: "economy" },
      lock,
    );
    await saveWorkPlan(
      workPath,
      {
        volumes: [
          {
            volume: 1,
            title: "雾起青崖",
            summary: "初入州府追查沉案",
            startChapter: 1,
            endChapter: 10,
            acts: [
              {
                id: "v1-a1",
                title: "第一幕 铜铃初鸣",
                startChapter: 1,
                endChapter: 5,
                goal: "查清封条",
              },
              {
                id: "v1-a2",
                title: "第二幕 钟楼对峙",
                startChapter: 6,
                endChapter: 10,
                goal: "夜探钟楼",
              },
            ],
          },
        ],
        outlines: [
          {
            position: 1,
            volume: 1,
            actId: "v1-a1",
            title: "旧章一",
            synopsis: "保留已存在的第 1 章细纲",
            conflict: "守卫阻拦",
            hook: "井底回响",
          },
        ],
      },
      lock,
    );

    const target = { mode: "fanqie", path: workPath };
    const req = { volume: 1, actId: "v1-a2", startChapter: 6, count: 2 };
    const port = createFakeModelPort([
      {
        text: JSON.stringify({
          chapters: [
            {
              position: 6,
              title: "夜探钟楼",
              synopsis: "沈砚潜入钟楼顶层查验暗格",
              conflict: "巡夜暗哨察觉动静",
              hook: "暗格内留有一枚铜印",
              emotionBeat: "紧绷转惊骇",
              involvedEntities: ["沈砚"],
            },
            {
              position: 7,
              title: "黎明搜捕",
              synopsis: "周判官下令全城搜查钟楼闯入者",
              conflict: "城门封锁难以脱身",
              hook: "旧识暗中递出通行符",
            },
          ],
        }),
      },
    ]);
    const ctx = await outlinePipeline.context(target, req, { clock, lock });
    const rec = makeRunRecord(ctx.runId, outlinePipeline.kind, target, req, clock.iso());
    const done = await executePipeline(
      outlinePipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.equal(port.calls.length, 1);

    await outlinePipeline.apply(done, { adopt: true }, { ...ctx, state: {} });
    const mergedPlan = await readWorkPlan(workPath);
    assert.equal(mergedPlan.outlines.length, 3, "按幕合并不得覆盖已有的第 1 章细纲");
    assert.equal(mergedPlan.outlines[0].title, "旧章一");
    assert.equal(mergedPlan.outlines[1].position, 6);
    assert.equal(mergedPlan.outlines[1].actId, "v1-a2");

    const created = await createChapterFromOutline(workPath, { position: 6 }, lock);
    assert.equal(created.meta.id, "ch-006");
    assert.equal(created.meta.title, "夜探钟楼");

    const preview = await previewChapterContext(workPath, { chapterId: "ch-006" });
    assert.equal(preview.outlineSource, "book-outline");
    assert.equal(preview.volumeTitle, "第1卷 雾起青崖");
    assert.equal(preview.actTitle, "第二幕 钟楼对峙");
    assert.equal(preview.nextChapterTitle, "第7章 黎明搜捕");
    assert.ok(preview.diagnostics.prefixTokens > 0);
    assert.ok(preview.diagnostics.suffixTokens > 0);
    assert.ok(
      preview.diagnostics.layers.some((l) => l.id === "l0-lookahead" && l.zone === "suffix"),
      "上下文透视应显示第 7 章下章衔接预告层",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("ledgerPipeline 注入已有实体/伏笔目录并在抽取中保留既有铁律与线程推进节拍", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-ledger-dir-"));
  try {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const workPath = path.join(root, "book-ledger-dir");
    await createWork(workPath, { id: "book-ledger-dir", title: "精准抽账测试" }, lock);
    const store = createBibleStore(lock, clock);
    const prov = { source: "author", at: clock.iso() };
    const seeded = await store.propose(
      workPath,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "ent-shen",
            kind: "character",
            name: "沈砚",
            aliases: ["砚哥"],
            summary: "巡夜主簿",
            locked: ["左袖藏铜匙"],
            provenance: prov,
          },
        },
        {
          type: "thread.upsert",
          thread: {
            id: "th-seal",
            title: "州府秘印失窃",
            kind: "mystery",
            opened: 1,
            beats: [{ chapter: 1, kind: "plant", note: "大印失踪" }],
            status: "open",
          },
        },
      ],
      prov,
    );
    for (const p of seeded) await store.decide(workPath, p.id, "accept");

    await saveChapter(
      workPath,
      {
        chapterId: "C004",
        title: "第四章 钟楼暗格",
        body: "沈砚在青崖钟楼的暗格里发现了失窃的州府秘印，决定连夜送回府衙。",
      },
      lock,
    );
    const target = { mode: "fanqie", path: workPath };
    const port = createFakeModelPort([
      {
        text: JSON.stringify({
          chapterSummary: "沈砚于青崖钟楼找到州府秘印。",
          deltas: [
            {
              quote: "沈砚在青崖钟楼的暗格里发现了失窃的州府秘印",
              kind: "entity",
              entityKind: "place",
              targetId: "ent-belltower",
              name: "青崖钟楼",
              detail: "城北废弃钟楼，藏有暗格",
            },
            {
              quote: "发现了失窃的州府秘印",
              kind: "thread",
              threadKind: "mystery",
              beatKind: "push",
              targetId: "th-seal",
              name: "州府秘印失窃",
              detail: "在钟楼暗格寻获秘印",
            },
          ],
        }),
      },
    ]);
    const ctx = await ledgerPipeline.context(target, { chapterId: "C004" }, { clock, lock });
    const rec = makeRunRecord(ctx.runId, ledgerPipeline.kind, target, ctx.request, clock.iso());
    const done = await executePipeline(
      ledgerPipeline,
      rec,
      ctx,
      makeGateway(port, clock),
      clock,
      new AbortController().signal,
    );
    assert.equal(done.state, "awaiting-author");
    assert.ok(
      port.calls[0].system.includes("ent-shen") && port.calls[0].system.includes("th-seal"),
      "记账提示词必须注入已有实体与伏笔 ID 目录以防重名分裂",
    );
    const bible = await store.read(workPath);
    const placeOp = bible.pending.find(
      (p) => p.op.type === "entity.upsert" && p.op.entity.id === "ent-belltower",
    )?.op;
    assert.equal(placeOp?.entity.kind, "place");
    const threadOp = bible.pending.find(
      (p) => p.op.type === "thread.upsert" && p.op.thread.id === "th-seal",
    )?.op;
    assert.equal(threadOp?.thread.opened, 1, "推进已有伏笔时应保留原 opened 章号");
    assert.equal(threadOp?.thread.beats[0].kind, "push");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
