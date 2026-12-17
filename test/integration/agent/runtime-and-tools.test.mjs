import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { classify } from "@zhizhang/core/errors";
import { obj } from "@zhizhang/core/schema";
import { defineTool, executeTool } from "@zhizhang/core/tool";
import { commands as f, fanqieTools } from "@zhizhang/fanqie";
import { withTempDir } from "../../support/fixtures.mjs";
import { createTestToolContext, createTestCommandContext } from "../../support/harness.mjs";
import { clipToolOutput, runTool } from "../../../packages/agent/src/tools.js";
import { toChatMessages } from "../../../packages/agent/src/projection.js";
import { createSlotRegistry } from "../../../packages/agent/src/manager-slots.js";
import { dispatchWorkbenchCommand } from "../../../apps/desktop/src/main/commands.js";
import { verifyClaimsAgainstSources } from "../../../packages/toutiao/src/domain/article-rules.js";

test("超长提案保留完整宿主数据，模型预算内输出可解析", async () => {
  const body = "甲\n乙😀".repeat(10000);
  const proposal = {
    id: "card",
    kind: "fanqie.chapter.save",
    title: "改写",
    fields: [],
    payload: { body },
  };
  const tool = defineTool({
    name: "proposal",
    description: "测试",
    roles: ["lead"],
    readonly: true,
    params: obj({}),
    run: async () => ({ body, proposal }),
  });
  const result = await runTool(
    [tool],
    { name: "proposal", id: "call", args: {} },
    { role: "lead", target: { mode: "fanqie", path: "." } },
  );
  assert.equal(result.isError, false);
  assert.equal(JSON.parse(result.text).proposal.id, "card");
  for (const limit of [1, 2, 12, 25, 512, 24000]) {
    const text = clipToolOutput(result.hostText, limit);
    assert.ok(text.length <= limit);
    JSON.parse(text);
  }
  const messages = toChatMessages(
    [
      {
        id: "a",
        at: 0,
        role: "assistant",
        text: "",
        toolCalls: [{ id: "call", name: "proposal", args: {} }],
      },
      { id: "b", at: 1, role: "tool", callId: "call", name: "proposal", ...result },
    ],
    { proposalKinds: [proposal.kind] },
  );
  assert.equal(messages.at(-1).proposals[0].payload.body, body);
});

test("第 33 和 64 个会话不会被当作空闲槽驱逐，HTTP 参数错误不重试", () => {
  const states = new Map();
  const registry = createSlotRegistry(
    { clock: { iso: () => "now" } },
    states,
    new Map(),
    () => "t",
    (_, id) => id,
  );
  for (let n = 1; n <= 64; n++) {
    const id = String(n);
    const slot = registry.createSlot({ path: "t" }, { id });
    slot.busy = true;
    assert.equal(states.get(id), slot);
  }
  assert.equal(states.size, 64);
  for (const status of [400, 404, 422])
    assert.equal(classify({ status, message: "bad" }, { provider: true }).spec.retry, false);
  assert.equal(classify({ status: 503, message: "later" }, { provider: true }).spec.retry, true);
});

test("异主体同数字只定位，不判为事实获证", () => {
  const { claims } = verifyClaimsAgainstSources("乙厂产量为1200吨。", [
    { id: "a", hash: "1", text: "甲厂产量为1200吨。" },
  ]);
  assert.ok(claims.some((c) => c.status === "located" && c.reviewRequired));
  assert.ok(claims.every((c) => c.status !== "supported"));
});

async function book(fn) {
  await withTempDir("zz-v6-tools-", async (root) => {
    const work = path.join(root, "book");
    await f.createWork(work, { id: "test", title: "工具测试", grade: "standard" });
    const ctx = createTestToolContext(root, {
      role: "lead",
      target: { mode: "fanqie", path: work },
    });
    const tools = fanqieTools("lead", ctx.target);
    const call = (name, args, context = ctx) =>
      executeTool(
        tools.find((t) => t.name === name),
        args,
        context,
      );
    await fn(work, call, ctx);
  });
}

test("质检覆盖 21 章幕尾与 31 章范围，缺章和空集不能通过", async () =>
  book(async (work, call) => {
    for (let i = 1; i <= 31; i++)
      await f.saveChapter(work, {
        chapterId: "ch-" + String(i).padStart(3, "0"),
        title: "雨",
        body: i === 21 ? "上一章写到这里。" : "他走进雨中。",
      });
    const gate = (scope, startPosition, endPosition) =>
      call("quality_gate", { scope, startPosition, endPosition });
    const act = await gate("act", 1, 21);
    assert.equal(act.coverage.checkedIds.at(-1), "ch-021");
    assert.ok(act.qaFailures.some((c) => c.chapterId === "ch-021"));
    assert.equal(act.mechanicalPassed, false);
    assert.equal((await gate("range", 1, 31)).count, 31);
    const missing = await gate("act", 31, 33);
    assert.deepEqual(missing.coverage.missingPositions, [32, 33]);
    assert.equal(missing.complete, false);
    const empty = await gate("range", 90, 91);
    assert.equal(empty.count, 0);
    assert.equal(empty.mechanicalPassed, false);
    const { writeFileSync } = await import("node:fs");
    const { inspectWorkCommand } = await import("../../../packages/fanqie/src/commands/inspect.js");
    const changed = await inspectWorkCommand(work, {
      chapterIds: ["ch-001"],
      onBody: (id) => {
        writeFileSync(path.join(work, "chapters", id + ".md"), "体检期间另存的正文");
      },
    });
    assert.deepEqual(changed.changedIds, ["ch-001"]);
    const stop = new AbortController();
    await assert.rejects(
      inspectWorkCommand(work, {
        chapterIds: ["ch-002"],
        signal: stop.signal,
        onBody: () => stop.abort(),
      }),
      { name: "AbortError" },
    );
  }));

test("真实上下文继承候选 B，改采纳 A 时下游进入待核，跨分支令牌失效", async () =>
  book(async (work, call, ctx) => {
    const chapterId = "ch-001";
    const doc = await f.saveChapter(work, { chapterId, title: "雨", body: "开头" });
    const stage = (id, body) =>
      f.stageCandidateDraft(work, {
        chapterId,
        title: "雨",
        body: body.repeat(60),
        candidateId: id,
      });
    await stage("a", "路线甲");
    await stage("b", "路线乙");
    const next = "ch-002";
    const context = await call("context_build", { chapterId: next, previousCandidateId: "b" });
    assert.ok(context.contextId);
    const draft = {
      chapterId: next,
      contextId: context.contextId,
      title: "落雨",
      body: "接上乙稿。".repeat(60),
    };
    assert.equal((await call("draft_stage", draft, { ...ctx })).code, "storage.conflict");
    assert.equal((await call("draft_stage", draft)).ok, true);
    assert.equal((await f.listCandidates(work, next))[0].derivedFrom.candidateId, "b");
    const accepted = await f.acceptCandidate(work, {
      chapterId,
      candidateId: "a",
      expectedCandidateRevision: (await f.readCandidate(work, chapterId, "a")).revision,
      expectedRevision: doc.meta.revision,
    });
    assert.equal(accepted.staleDownstreamCandidates.length, 1);
    assert.equal((await f.listCandidates(work, chapterId)).length, 2);
  }));

test("章节分段读取无缺字，换稿后拒绝旧游标", async () =>
  book(async (work, call) => {
    const chapterId = "ch-001",
      body = "一".repeat(199) + "😀" + "二".repeat(150);
    const doc = await f.saveChapter(work, { chapterId, title: "雨", body });
    const args = { scope: "chapter", chapterId, maxChars: 200 };
    const first = await call("chapter_read", args);
    const page = { ...args, expectedRevision: first.revision, offset: first.nextOffset };
    const second = await call("chapter_read", page);
    assert.equal(first.body + second.body, body);
    await f.saveChapter(work, { chapterId, body: "正文变动", expectedRevision: doc.meta.revision });
    assert.equal((await call("chapter_read", page)).code, "storage.conflict");
  }));

test("章纲并发编辑不同章保留双方修改，同章冲突不覆盖", async () =>
  book(async (work) => {
    const item = (position) => ({
      position,
      title: "雨",
      synopsis: "天晴",
      conflict: "拦路",
      hook: "尾声",
    });
    const volume = {
      volume: 1,
      title: "初雪",
      summary: "冬日来信",
      startChapter: 1,
      endChapter: 5,
    };
    await f.saveWorkPlan(work, { volumes: [volume], baseVolumes: [] });
    await assert.rejects(f.saveWorkPlan(work, { volumes: [], baseVolumes: [] }), {
      code: "storage.conflict",
    });
    assert.equal((await f.readWorkPlan(work)).volumes[0].title, volume.title);
    const base = [item(1), item(2)];
    await f.saveWorkPlan(work, { outlines: base });
    const save = (outlines) => f.saveWorkPlan(work, { outlines, baseOutlines: base });
    await save([{ ...item(1), title: "甲" }, item(2)]);
    const updated = await save([item(1), { ...item(2), title: "乙" }]);
    assert.deepEqual(
      updated.outlines.map((o) => o.title),
      ["甲", "乙"],
    );
    await assert.rejects(save([{ ...item(1), title: "丙" }, item(2)]), {
      code: "storage.conflict",
    });
  }));

test("浏览器旧稿快照按字节区分同名文件，原始备份与预览一致", async () => {
  await withTempDir("zz-upload-", async (root) => {
    const ctx = createTestCommandContext(root);
    const run = (command, input) =>
      dispatchWorkbenchCommand({ command: "fanqie.work." + command, input }, ctx);
    const common = { root, sourceKind: "single_txt", sourcePath: "草稿.txt" };
    const bytes = Buffer.from("\ufeff第一章 雨\r\n雨落在街上。\r\n第二章 晴\r\n晴天。");
    const preview = (upload) =>
      run("previewLegacy", { ...common, upload: upload.toString("base64") });
    const one = await preview(bytes),
      two = await preview(Buffer.from("第一章 雪\n雪天。"));
    assert.notEqual(one.sourceHash, two.sourceHash);
    const input = { ...common, snapshotId: one.snapshotId, title: "旧书" };
    await assert.rejects(run("importLegacy", { ...input, stripNotes: true }), {
      code: "storage.conflict",
    });
    const result = await run("importLegacy", input);
    assert.equal(result.chapterCount, one.chapterCount);
    assert.deepEqual(await fs.readFile(path.join(result.backupDir, "草稿.txt")), bytes);
    await assert.rejects(run("importLegacy", input), { code: "storage.conflict" });
  });
});

test("三个节奏分别覆盖试写、首章、前三章与续写，已有内容优先续写", async () => {
  const { openingGuide } = await import("../../../packages/fanqie/src/domain/opening.js");
  const routes = [{ position: 1, trial: true }, { position: 1 }, { position: 3 }, { position: 4 }];
  const guides = new Set();
  for (const pace of ["fast", "slow", "steady"]) {
    const results = routes.map((input) =>
      openingGuide({ ...input, pace, genre: pace === "steady" ? "现实" : "悬疑", hasSample: true }),
    );
    assert.deepEqual(
      results.map((r) => r.route),
      ["trial", "first", "early", "continuation"],
    );
    for (const r of results) {
      assert.match(r.guide, /作者样段/);
      guides.add(r.guide);
    }
    assert.equal(openingGuide({ pace, position: 1, continuing: true }).route, "continuation");
  }
  assert.equal(guides.size, 12);
});

test("后台暂存等待租约期间被停止，回执不再落稿", async () => {
  const stop = new AbortController();
  let writes = 0;
  const tool = defineTool({
    name: "stage",
    writesWorkspace: true,
    params: obj({}),
    roles: ["lead"],
    description: "暂存",
    run: async () => ({ count: ++writes }),
  });
  await assert.rejects(
    executeTool(
      tool,
      {},
      {
        signal: stop.signal,
        withWriteLease: async (task) => {
          stop.abort();
          return task();
        },
      },
    ),
    { code: "run.stopped" },
  );
  assert.equal(writes, 0);
});

test("时间切片拦截倒填的未来证据和未发生的兑现状态", async () => {
  const { asOfBible } = await import("../../../packages/fanqie/src/bible/view.js");
  const evidence = { chapter: 9, quote: "后来才知道", located: true };
  const bible = {
    entities: [],
    states: [{ since: 1, provenance: { source: "ledger", chapter: 9 }, value: "后期身份" }],
    knowledge: [{ since: 1, evidence }],
    threads: [{ opened: 1, closedAt: 9, status: "paid", beats: [{ kind: "pay", chapter: 9 }] }],
  };
  const early = asOfBible(bible, 2);
  assert.equal(early.states.length, 0);
  assert.equal(early.knowledge.length, 0);
  assert.equal(early.threads[0].status, "open");
  assert.equal(early.threads[0].closedAt, undefined);
  assert.equal(asOfBible(bible, 10).knowledge.length, 1);
  assert.equal(asOfBible(bible, 10).threads.length, 0);
});

test("上下文仅使用版本匹配的前章摘要，改稿后不引用旧情节或未来正文", async () =>
  book(async (work, call) => {
    const chapterId = "ch-001";
    const doc = await f.saveChapter(work, { chapterId, title: "初雪", body: "雪落无声。" });
    await f.saveChapter(work, { chapterId: "ch-003", title: "后日", body: "未来暗语青鸾。" });
    const file = path.join(work, "bible", "bible.json");
    const bible = JSON.parse(await fs.readFile(file, "utf8"));
    bible.chapters = [
      {
        chapter: chapterId,
        position: 1,
        revision: doc.meta.revision,
        summary: "院中有一只白鹤",
        handoff: { ending: "雪停", openQuestions: [], positions: {}, carried: [] },
        hook: "敲门",
        emotion: "平静",
      },
    ];
    await fs.writeFile(file, JSON.stringify(bible));
    const read = async () => {
      const result = await call("context_build", { chapterId: "ch-002", renderText: true });
      assert.ok(result.ok, result.message);
      return result.prefixText + result.suffixText;
    };
    const first = await read();
    assert.match(first, /院中有一只白鹤/);
    assert.doesNotMatch(first, /未来暗语青鸾/);
    await f.saveChapter(work, {
      chapterId,
      expectedRevision: doc.meta.revision,
      body: "阳光下，院子空无一物。",
    });
    assert.doesNotMatch(await read(), /院中有一只白鹤|未来暗语青鸾/);
  }));

test("按作品限制主模型、压缩和子任务去向，地址变更后允许列表失效", async () => {
  const { createModelServices } = await import("../../../apps/desktop/src/main/models.js");
  const { modelDestination } = await import("../../../apps/desktop/src/shared/roles.js");
  const connections = [
    { id: "a", provider: "openai", baseUrl: "http://127.0.0.1:3000" },
    { id: "b", provider: "openai", baseUrl: "https://cloud.example" },
  ];
  const models = {
    connections,
    roles: {
      primary: { model: "local", connection: "a" },
      fast: { model: "fast", connection: "b" },
    },
  };
  const modelPolicies = [
    { path: "one", policy: "local" },
    { path: "two", policy: "primary" },
    {
      path: "three",
      policy: "allowed",
      primary: modelDestination(models, "primary"),
      fast: modelDestination(models, "fast"),
    },
  ];
  const settings = { engine: { concurrency: { global: 1, perRun: 1 }, modelPolicies }, models };
  const service = createModelServices({
    config: { settings: () => settings, connection: (id) => connections.find((c) => c.id === id) },
  });
  const get = (path, tier = "fast") => service.bindingForTier(tier, path).connection;
  assert.equal(get("one"), "a");
  assert.equal(get("two"), "a");
  assert.equal(get("three"), "b");
  assert.equal(get("default"), "a");
  connections[1].baseUrl = "https://changed.example";
  assert.throws(() => get("three"), { code: "gate.denied" });
  connections[0].baseUrl = "https://remote.example";
  for (const tier of ["primary", "fast"])
    assert.throws(() => get("one", tier), { code: "gate.denied" });
  assert.equal(get("two"), "a");
});

test("试写保存后继承慢燃节奏，确定作品卡后采用新节奏", async () =>
  withTempDir("zz-trial-", async (root) => {
    const ctx = createTestCommandContext(root);
    const { workPath } = await dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: {
          root,
          title: "试写",
          grade: "standard",
          premise: "雨天",
          opening: "忽然下起了雨。",
          openingPace: "slow",
        },
      },
      ctx,
    );
    const { resolveWorkPace } =
      await import("../../../packages/fanqie/src/context/pace-resolve.js");
    assert.equal(await resolveWorkPace(workPath), "slow");
    await fs.writeFile(path.join(workPath, "plan", "card.json"), JSON.stringify({ pace: "fast" }));
    assert.equal(await resolveWorkPace(workPath), "fast");
  }));

test("本地文件夹旧稿导入经过持久化暂存校验，预览后盘面变更将被 storage.conflict 拦截", async () => {
  await withTempDir("zz-folder-snap-", async (root) => {
    const ctx = createTestCommandContext(root);
    const run = (command, input) =>
      dispatchWorkbenchCommand({ command: "fanqie.work." + command, input }, ctx);
    const folder = path.join(root, "legacy-src");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "01-开局.txt"), "林默推开门。", "utf8");
    await fs.writeFile(path.join(folder, "02-入夜.txt"), "窗外起风。", "utf8");

    const preview1 = await run("previewLegacy", {
      root,
      sourceKind: "folder",
      sourcePath: folder,
    });
    assert.ok(preview1.snapshotId);
    assert.equal(preview1.chapterCount, 2);

    // 预览后修改目录中某个文件，使用旧 snapshotId 导入必须被拦截
    await fs.writeFile(path.join(folder, "02-入夜.txt"), "盘面已被外部改写。", "utf8");
    await assert.rejects(
      run("importLegacy", {
        root,
        sourceKind: "folder",
        sourcePath: folder,
        snapshotId: preview1.snapshotId,
        title: "变更拦截书",
      }),
      { code: "storage.conflict" },
    );

    // 重新预览后可顺利导入
    const preview2 = await run("previewLegacy", {
      root,
      sourceKind: "folder",
      sourcePath: folder,
    });
    const imported = await run("importLegacy", {
      root,
      sourceKind: "folder",
      sourcePath: folder,
      snapshotId: preview2.snapshotId,
      title: "本地目录书",
    });
    assert.equal(imported.chapterCount, 2);
  });
});

test("ConfigService.pruneModelPolicies 自动清理已删除目标并保留有效目录", async () => {
  const { createConfigService } = await import("../../../apps/desktop/src/main/services/config.js");
  await withTempDir("zz-prune-policy-", async (root) => {
    const existingBook = path.join(root, "existing-book");
    const missingBook = path.join(root, "deleted-book");
    await fs.mkdir(existingBook, { recursive: true });
    const cfg = await createConfigService({
      stateRoot: path.join(root, "user-data"),
      cipher: {
        available: () => true,
        encrypt: (s) => s,
        decrypt: (s) => s,
      },
    });
    await cfg.savePatch({
      engine: {
        ...cfg.settings().engine,
        modelPolicies: [
          { path: existingBook, policy: "local" },
          { path: missingBook, policy: "primary" },
        ],
      },
    });
    assert.equal(cfg.settings().engine.modelPolicies.length, 2);
    const removed = await cfg.pruneModelPolicies();
    assert.equal(removed, 1);
    assert.deepEqual(
      cfg.settings().engine.modelPolicies.map((p) => p.path),
      [existingBook],
    );
    // 再次执行幂等返回 0
    assert.equal(await cfg.pruneModelPolicies(), 0);
  });
});
