import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { describe, it } from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { buildChapterContext } = await importTs("packages/fanqie/src/context/index.ts");
const { createLearningStore } = await importTs("packages/fanqie/src/learning/store.ts");
const { formatRunDebrief, userPrompt } = await importTs("apps/desktop/src/session/prompt.ts");
const { compactConversation } = await importTs("apps/desktop/src/session/compact.ts");

let cached;
const desktop = () => (cached ??= importBundle("test/support/desktop-entry.ts"));
const TARGET = { mode: "fanqie", path: "/tmp/pi-kernel-work" };

test("userPrompt 注入划词选区、@引用上下文与新增协作意图", () => {
  const msg = userPrompt("看看这段节奏", "diagnose", {
    workTitle: "云海闻铃",
    chapter: "ch-003",
    title: "夜探青崖",
    selection: { text: "风灯熄灭的那一刻，铜铃忽然无风自鸣。", paragraphStart: 4, paragraphEnd: 5 },
    mentions: [{ kind: "chapter", id: "ch-001", label: "雨夜开篇" }],
  });
  assert.ok(msg.includes("ch-003"));
  assert.ok(msg.includes("风灯熄灭的那一刻"));
  assert.ok(msg.includes("@章节:雨夜开篇(ch-001)"));
  assert.ok(msg.includes("深度诊断"));
});

test("formatRunDebrief 为等待作者决定与失败流水线生成零额外模型调用的简报", () => {
  const awaiting = formatRunDebrief({
    id: "run-1",
    kind: "fanqie.chapter",
    state: "awaiting-author",
    target: { mode: "fanqie", path: "/tmp/work" },
    stages: ["prepare", "draft", "review"],
    usage: { input: 1200, output: 800, cached: 0, calls: 2, costUsd: 0 },
    created: "2026-01-01T00:00:00.000Z",
    updated: "2026-01-01T00:01:00.000Z",
  });
  assert.ok(awaiting.includes("run-1"));
  assert.ok(awaiting.includes("prepare → draft → review"));
  assert.ok(awaiting.includes("段落对照"));

  const failed = formatRunDebrief({
    id: "run-2",
    kind: "toutiao.article",
    state: "failed",
    target: { mode: "toutiao", path: "/tmp/art" },
    stages: ["prepare"],
    usage: { input: 500, output: 100, cached: 0, calls: 1, costUsd: 0 },
    created: "2026-01-01T00:00:00.000Z",
    updated: "2026-01-01T00:01:00.000Z",
    error: { code: "model.timeout", message: "模型响应超时" },
  });
  assert.ok(failed.includes("模型响应超时"));
});

test("buildChapterContext 将结构化 WritingBrief 注入任务块", () => {
  const packet = buildChapterContext({
    chapterId: "ch-002",
    position: 2,
    outlineText: "第二章细纲",
    previousBody: "第一章结尾。",
    bible: {
      entities: [],
      states: [],
      threads: [],
      knowledge: [],
      chapters: [],
      style: { contract: "", rules: [], voiceSamples: [] },
      pending: [],
    },
    view: { position: 2, entities: [], states: [], threads: [], knowledge: [] },
    hits: [],
    recentSummaries: [],
    budget: 2000,
    previousTextMode: { kind: "full", maxChars: 2000 },
    brief: {
      goal: "让主角当众亮出账簿反杀",
      agreedBeats: ["先示弱引对手露底", "当堂摊开旧账簿"],
      mustKeepQuotes: ["这本账，我替你算了三年。"],
      avoidPatterns: ["不要用大段心理独白解释"],
    },
  });
  const taskBlock = packet.suffix.find((b) => b.source.kind === "outline");
  assert.ok(taskBlock);
  assert.ok(taskBlock.text.includes("写作任务单"));
  assert.ok(taskBlock.text.includes("这本账，我替你算了三年。"));
});

test("LearningStore 支持 proposeOnly 提议态与作者显式 accept/dismiss（且 dismiss 不重新自动晋升）", async () => {
  await withTempDir("zz-learning-decide-", async (dir) => {
    const clock = createFakeClock();
    const store = createLearningStore(createLockService(clock));
    const edit = {
      signature: "delete:filler-intro",
      kind: "delete",
      condition: "段首出现冗长铺垫时",
      change: "直接删去铺垫从动作切入",
      why: "保持开篇节奏紧凑",
      before: "其实说起来那天天气本来就不好，他才走进去。",
      after: "他推门走了进去。",
    };

    for (let i = 0; i < 3; i++) {
      await store.record(dir, [edit], {
        chapter: `ch-00${i + 1}`,
        nowIso: clock.iso(),
        proposeOnly: true,
      });
    }
    const proposed = await store.read(dir);
    assert.equal(proposed.patterns[0].status, "proposed");

    const accepted = await store.decide(dir, edit.signature, "accept", clock.iso());
    assert.equal(accepted.rules.length, 1);

    const dismissed = await store.decide(dir, edit.signature, "dismiss", clock.iso());
    assert.equal(dismissed.state.patterns[0].status, "dismissed");
    assert.equal(dismissed.rules.length, 0);

    // Repeating dismissed pattern should keep it dismissed rather than re-promoting automatically
    await store.record(dir, [edit], { chapter: "ch-004", nowIso: clock.iso(), proposeOnly: false });
    assert.equal((await store.read(dir)).patterns[0].status, "dismissed");
  });
});

test("compactConversation skips summarization safely when recent tokens fit keepRecentTokens without overflowing", async () => {
  await withTempDir("zz-compact-guard-", async (dir) => {
    const clock = createFakeClock(1000);
    const { createConversationStore, createModelGateway } = await desktop();
    const store = createConversationStore(dir, clock);
    const gw = createModelGateway(
      {
        async stream() {
          throw new Error("should not call model");
        },
      },
      { globalConcurrency: 1, perRunConcurrency: 1, roles: {} },
      clock,
    );
    let called = false;
    const conv = await store.create(TARGET, "短对话");
    conv.messages.push(
      { id: "m1", role: "user", text: "你好", at: 1 },
      { id: "m2", role: "assistant", text: "你好", at: 2 },
    );
    await store.save(conv);
    const res = await compactConversation(
      {
        clock,
        store,
        gateway: () => gw,
        port: () => ({
          async turn() {
            called = true;
            return {
              text: "summary",
              toolCalls: [],
              usage: { input: 1, cachedInput: 0, output: 1 },
              cost: 0,
            };
          },
        }),
        binding: () => ({ connection: "c", model: "m", maxTokens: 4096 }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 10_000 }),
        nextId: (p) => `${p}-1`,
        emit: () => undefined,
      },
      conv,
      "fanqie:test",
      "system",
    );
    assert.equal(called, false);
    assert.equal(res.summary, "");
    assert.equal(res.tokensAfter, res.tokensBefore);
  });
});

describe("PI 内核适配与会话集成", () => {
  it("resolvePiProviderId, repairOrphanedToolCalls, toChatMessages, and ModelGateway", async () => {
    const { resolvePiProviderId, repairOrphanedToolCalls, toChatMessages, createModelGateway } =
      await desktop();
    assert.equal(resolvePiProviderId("kimi"), "moonshotai-cn");
    assert.equal(resolvePiProviderId("qwen"), "qwen-token-plan-cn");
    assert.equal(resolvePiProviderId("glm"), "zai-coding-cn");
    assert.equal(resolvePiProviderId("gemini"), "google");
    assert.equal(resolvePiProviderId("claude"), "anthropic");

    const repaired = repairOrphanedToolCalls([
      { role: "user", id: "u1", text: "读一下第一章", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "",
        at: 2,
        toolCalls: [
          { id: "c1", name: "read_chapter", args: { chapter: "ch-001" } },
          { id: "c2", name: "read_bible", args: {} },
        ],
      },
      {
        role: "tool",
        id: "r1",
        callId: "c1",
        name: "read_chapter",
        text: "正文",
        isError: false,
        at: 3,
      },
      { role: "user", id: "u2", text: "继续吧", at: 4 },
    ]);
    assert.equal(repaired.length, 5);
    assert.match(repaired[3].text, /run\.stopped/);

    const view = toChatMessages([
      { role: "user", id: "u1", text: "帮我拆一下节奏", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "",
        thinking: "思路1",
        toolCalls: [{ id: "c1", name: "x", args: {} }],
        at: 2,
      },
      { role: "tool", id: "r1", callId: "c1", name: "x", text: "{}", isError: false, at: 3 },
      { role: "assistant", id: "a2", text: "最终建议", thinking: "思路2", toolCalls: [], at: 4 },
    ]);
    assert.equal(view[1].thinking, "思路1\n\n思路2");

    const clock = createFakeClock(1000);
    const seen = [];
    const gw = createModelGateway(
      {
        async stream(req) {
          seen.push(req);
          return { text: "ok", usage: { input: 100, cachedInput: 60, output: 20 }, cost: 0 };
        },
      },
      {
        globalConcurrency: 2,
        perRunConcurrency: 2,
        roles: {
          writer: { connection: "c1", model: "m1", thinking: "low", temperature: 0.9 },
          reviewer: { connection: "c1", model: "m1", thinking: "high", temperature: 0.2 },
        },
      },
      clock,
    );
    await gw.run(
      "writer",
      { system: "s", user: "u" },
      { runId: "run-01", stage: "draft", signal: new AbortController().signal },
    );
    await gw.run(
      "reviewer",
      { system: "s", user: "u" },
      { runId: "run-01", stage: "review", signal: new AbortController().signal },
    );
    assert.equal(seen[0].thinking, "low");
    assert.equal(seen[1].thinking, "high");
  });

  it("SessionManager 透传角色参数、流式推送 thinking_delta 并在溢出与限流时自动恢复", async () => {
    const { createSessionManager, createConversationStore, createModelGateway, AppError } =
      await desktop();
    await withTempDir("zz-pi-session-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const events = [];
      const seenRequests = [];
      let callCount = 0;

      const assistantPort = {
        async turn(req, _signal, on) {
          seenRequests.push(req);
          callCount += 1;
          if (callCount === 1) throw new AppError("model.rate_limited", "429 rate limited");
          if (req.tools.length === 0) {
            return {
              text: "已压缩的历史摘要",
              toolCalls: [],
              usage: { input: 50, cachedInput: 0, output: 20 },
              cost: 0,
            };
          }
          if (
            req.messages.some((m) => m.role === "user" && m.text.includes("触发溢出")) &&
            !req.messages.some((m) => m.role === "summary")
          ) {
            throw new AppError("model.context_overflow", "prompt is too long");
          }
          on({ type: "thinking_delta", delta: "推演思路A" });
          on({ type: "thinking_delta", delta: "→推演思路B" });
          on({ type: "text_delta", delta: "最终建议正文" });
          return {
            text: "最终建议正文",
            thinking: "推演思路A→推演思路B",
            toolCalls: [],
            usage: { input: 320, cachedInput: 240, output: 80 },
            cost: 0.01,
          };
        },
      };

      const gw = createModelGateway(
        {
          async stream() {
            return { text: "", usage: { input: 0, cachedInput: 0, output: 0 }, cost: 0 };
          },
        },
        { globalConcurrency: 2, perRunConcurrency: 2, roles: {} },
        clock,
      );

      const manager = createSessionManager({
        clock,
        store,
        gateway: () => gw,
        port: () => assistantPort,
        binding: () => ({
          connection: "conn-1",
          model: "claude-sonnet",
          contextWindow: 128_000,
          maxTokens: 4096,
          thinking: "high",
          temperature: 0.35,
        }),
        tools: () => [
          {
            name: "read_dummy",
            description: "dummy",
            jsonSchema: { type: "object", properties: {} },
            readonly: true,
            parse: (v) => v,
            run: async () => ({ ok: true }),
          },
        ],
        toolCtx: () => ({}),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        title: async () => "测试长篇",
        emit: (ev) => events.push(ev),
      });

      const { conversationId } = await manager.send(TARGET, { text: "第一轮提问" });
      await manager.idle(TARGET);
      assert.deepEqual(
        events
          .filter((e) => e.kind === "session" && e.event.type === "thinking_delta")
          .map((e) => e.event.delta),
        ["推演思路A", "→推演思路B"],
      );
      assert.equal(seenRequests.at(-1).sessionId, conversationId);
      assert.equal((await manager.view(TARGET)).task?.cachedTokens, 240);

      await manager.send(TARGET, { text: "触发溢出测试" });
      await manager.idle(TARGET);
      assert.equal(
        events.filter((e) => e.kind === "session" && e.event.type === "compacted").length,
        1,
      );
      await manager.dispose();
    });
  });

  it("stop cancels an in-flight send before store.save resolves and clears running state", async () => {
    const { createSessionManager, createConversationStore, createModelGateway, AppError } =
      await desktop();
    const clock = createFakeClock(Date.UTC(2026, 4, 15, 13, 0, 0));
    const events = [];
    let releaseSave = () => {};
    let markSaveBlocked = () => {};
    const saveBlocked = new Promise((resolve) => {
      markSaveBlocked = resolve;
    });
    let markTurnStarted = () => {};
    const turnStarted = new Promise((resolve) => {
      markTurnStarted = resolve;
    });
    let saveDelayNext = false;
    let portCalls = 0;

    await withTempDir("zz-stop-race-", async (convDir) => {
      const innerStore = createConversationStore(convDir, clock);
      const store = {
        ...innerStore,
        async save(conv) {
          await innerStore.save(conv);
          if (saveDelayNext) {
            await new Promise((resolve) => {
              releaseSave = resolve;
              markSaveBlocked();
            });
          }
        },
      };
      const gw = createModelGateway(
        {
          async stream() {
            return { text: "", usage: { input: 0, cachedInput: 0, output: 0 }, cost: 0 };
          },
        },
        { globalConcurrency: 2, perRunConcurrency: 2, roles: {} },
        clock,
      );
      const assistantPort = {
        async turn(_req, signal) {
          portCalls += 1;
          markTurnStarted();
          return await new Promise((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => reject(new AppError("run.stopped", "cancelled")),
              {
                once: true,
              },
            );
          });
        },
      };
      const manager = createSessionManager({
        clock,
        store,
        gateway: () => gw,
        port: () => assistantPort,
        binding: () => ({
          connection: "conn-1",
          model: "claude-sonnet",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        tools: () => [],
        toolCtx: () => ({}),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        title: async () => "测试长篇",
        emit: (ev) => events.push(ev),
      });

      await manager.view(TARGET);
      saveDelayNext = true;
      const sendPromise = manager.send(TARGET, { text: "E2E-HOLD" });
      await saveBlocked;
      const stopPromise = manager.stop(TARGET);
      releaseSave();
      await Promise.all([sendPromise, stopPromise]);

      assert.equal(portCalls, 0);
      assert.deepEqual(manager.running(), []);
      assert.ok(
        events.some(
          (e) => e.kind === "session" && e.event.type === "end" && e.event.reason === "cancelled",
        ),
      );
      assert.ok(
        events.some((e) => e.kind === "session" && e.event.type === "busy" && !e.event.busy),
      );

      saveDelayNext = false;
      const secondSend = await manager.send(TARGET, { text: "E2E-HOLD-2" });
      assert.ok(secondSend.conversationId);
      await turnStarted;
      await manager.stop(TARGET);
      assert.equal(portCalls, 1);
      assert.deepEqual(manager.running(), []);
      await manager.dispose();
    });
  });

  it("shouldEnableReasoning 为非目录推理模型开启思考，createRunDeltaBroadcaster 隔离并行 fanOut 分支", async () => {
    const { shouldEnableReasoning, createRunDeltaBroadcaster } = await desktop();
    assert.equal(shouldEnableReasoning("deepseek-reasoner", undefined, undefined), true);
    assert.equal(shouldEnableReasoning("qwen-max", false, "low"), true);
    assert.equal(shouldEnableReasoning("qwen-max", false, "off"), false);
    assert.equal(shouldEnableReasoning("plain-chat", undefined, undefined), false);

    const emitted = [];
    const target = { mode: "fanqie", path: "/tmp/w" };
    const broadcaster = createRunDeltaBroadcaster((ev) => emitted.push(ev), target, "run-fanout");
    broadcaster.startStage("draft-0");
    broadcaster.startStage("draft-1");
    broadcaster.pushDelta("draft-0", "A".repeat(3990));
    broadcaster.pushDelta("draft-1", "B".repeat(20));
    broadcaster.pushDelta("draft-0", "C".repeat(30));
    await new Promise((resolve) => setTimeout(resolve, 160));
    broadcaster.dispose();

    const resets = emitted.filter((e) => e.reset);
    assert.equal(resets.length, 2);
    const d0 = emitted
      .filter((e) => e.stageId === "draft-0")
      .map((e) => e.delta)
      .join("");
    const d1 = emitted
      .filter((e) => e.stageId === "draft-1")
      .map((e) => e.delta)
      .join("");
    assert.equal(d0.length, 4000);
    assert.equal(d1, "B".repeat(20));
  });

  it("compactConversation 保护当前活跃用户轮不被清空，injectDebrief 在 busy 时排队延后注入", async () => {
    const { createConversationStore, createModelGateway, createSessionManager } = await desktop();
    const clock = createFakeClock(3000);
    await withTempDir("zhizhang-compact-active-", async (dir) => {
      const store = createConversationStore(dir, clock);
      const gw = createModelGateway(
        {
          async stream() {
            return { text: "s", usage: { input: 1, cachedInput: 0, output: 1 }, cost: 0 };
          },
        },
        { globalConcurrency: 1, perRunConcurrency: 1, roles: {} },
        clock,
      );
      const conv = await store.create(TARGET, "活跃轮保护");
      conv.messages.push(
        { id: "u0", role: "user", text: "第一轮", at: 1 },
        { id: "a0", role: "assistant", text: "好的", toolCalls: [], at: 2 },
        { id: "u1", role: "user", text: "当前问题", at: 3 },
        {
          id: "a1",
          role: "assistant",
          text: "",
          toolCalls: [{ id: "tc1", name: "read", args: {} }],
          at: 4,
        },
        {
          id: "r1",
          role: "tool",
          callId: "tc1",
          name: "read",
          text: "正".repeat(25_000),
          isError: false,
          at: 5,
        },
      );
      await store.save(conv);
      let compactPrompt = "";
      await compactConversation(
        {
          clock,
          store,
          gateway: () => gw,
          port: () => ({
            async turn(req) {
              compactPrompt = req.messages[0].text;
              return {
                text: "此前摘要",
                toolCalls: [],
                usage: { input: 10, cachedInput: 0, output: 5 },
                cost: 0,
              };
            },
          }),
          binding: () => ({ connection: "c", model: "m", maxTokens: 4096 }),
          context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 1000 }),
          nextId: (p) => `${p}-n`,
          emit: () => undefined,
        },
        conv,
        "fanqie:test",
        "system",
      );
      assert.ok(!compactPrompt.includes("当前问题"));
      assert.ok(conv.messages.some((m) => m.role === "user" && m.text === "当前问题"));
      assert.ok(conv.messages.some((m) => m.role === "tool" && m.callId === "tc1"));

      let releaseRound;
      const roundBlocked = new Promise((resolve) => {
        releaseRound = resolve;
      });
      let markEntered;
      const roundEntered = new Promise((resolve) => {
        markEntered = resolve;
      });
      const manager = createSessionManager({
        clock,
        store,
        gateway: () => gw,
        port: () => ({
          async turn() {
            markEntered();
            await roundBlocked;
            return {
              text: "已回复",
              toolCalls: [],
              usage: { input: 5, cachedInput: 0, output: 5 },
              cost: 0,
            };
          },
        }),
        binding: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        tools: () => [],
        toolCtx: () => ({}),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        title: async () => "测试长篇",
        emit: () => undefined,
      });

      const sendTarget = { mode: "fanqie", path: dir };
      await manager.send(sendTarget, { text: "触发提问" });
      await roundEntered;
      await manager.injectDebrief(sendTarget, "流水线已完成");
      const midView = await manager.view(sendTarget);
      assert.equal(
        midView.messages.some((m) => m.text.includes("流水线已完成")),
        false,
      );
      releaseRound();
      await manager.idle(sendTarget);
      const endView = await manager.view(sendTarget);
      const lastMsg = endView.messages[endView.messages.length - 1];
      assert.equal(lastMsg.role, "system");
      assert.ok(lastMsg.text.includes("流水线已完成"));
      await manager.dispose();
    });
  });

  it("piModelCatalog 直接读取 @earendil-works/pi-ai 内置目录且 createSseHub 主动断开通路拥堵慢客户端", async () => {
    const { piModelCatalog, createSseHub } = await desktop();
    const catalog = await piModelCatalog(
      {
        id: "anthropic",
        provider: "anthropic",
        api: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        apiKey: "k",
        keyless: false,
        contextWindow: 200_000,
        maxTokens: 8192,
      },
      "claude-sonnet-4-5",
      "",
    );
    assert.equal(catalog.source, "pi");
    assert.ok(catalog.models.length > 0);

    const hub = createSseHub(4);
    let destroyed = false;
    const listeners = new Map();
    const mockReq = { on: () => mockReq };
    const mockRes = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead: () => {},
      write: () => true,
      destroy: () => {
        destroyed = true;
        mockRes.destroyed = true;
      },
      on: (ev, fn) => {
        listeners.set(ev, fn);
        return mockRes;
      },
    };
    hub.add(mockReq, mockRes);
    assert.equal(hub.size(), 1);
    mockRes.writableLength = 300_000;
    hub.broadcast({ kind: "running", rows: [] });
    assert.equal(destroyed, true);
    assert.equal(hub.size(), 0);
  });

  it("toChatMessages 正确投影 Agent 提案工具输出为 proposals 卡片，并严格隔离 MCP 与跨模式提示词", async () => {
    const {
      toChatMessages,
      fanqieModule,
      toutiaoModule,
      executeTool,
      createFanqieMcpServer,
      contextTokens,
      systemPrompt,
      createWorkspaceService,
      createLockService,
      FORMAT_VERSION,
    } = await desktop();

    const fTools = fanqieModule.tools("assistant", { mode: "fanqie", path: "/tmp/work" });
    const bibleTool = fTools.find((t) => t.name === "fanqie_propose_bible");
    assert.ok(bibleTool, "应注册 fanqie_propose_bible 工具");
    assert.equal(bibleTool.readonly, true);
    assert.equal(bibleTool.hostOnly, true);

    // 缺参时应返回 ok:false（而非被 executeTool 覆写为 ok:true）
    const badRes = await executeTool(bibleTool, { entryType: "entity" }, {});
    assert.equal(badRes.ok, false);
    assert.equal(badRes.code, "input.invalid");

    // MCP Server 严禁暴露 hostOnly 工具（fanqie_open_compare / prefill_brief / suggest_patch / propose_*）
    const mcp = createFanqieMcpServer({ workPath: "/tmp/work" });
    const mcpNames = new Set(mcp.tools.map((t) => t.name));
    for (const forbidden of [
      "fanqie_open_compare",
      "fanqie_prefill_brief",
      "fanqie_suggest_patch",
      "fanqie_propose_bible",
      "fanqie_propose_outline",
      "fanqie_propose_chapter",
      "fanqie_propose_work_settings",
    ]) {
      assert.equal(mcpNames.has(forbidden), false, `MCP 不应暴露 UI 专属工具: ${forbidden}`);
    }

    // contextTokens 计入工具 Schema 开销；头条系统提示不泄漏番茄工具名
    const baseTokens = contextTokens("sys", []);
    const withToolsTokens = contextTokens(
      "sys",
      [],
      [{ name: "t1", description: "desc", parameters: { type: "object", properties: {} } }],
    );
    assert.ok(withToolsTokens > baseTokens);
    const ttSys = systemPrompt({
      target: { mode: "toutiao", path: "/tmp/article" },
      preferences: "",
      readonly: false,
    });
    assert.equal(ttSys.includes("fanqie_start_chapter"), false);

    // WorkspaceService: v2->v3 root.json 自动升级与 takeOver 补跑 ensureLayout
    await withTempDir("zz-ws-upgrade-", async (wsDir) => {
      const clock = createFakeClock(5000);
      const locks1 = createLockService(clock);
      const locks2 = createLockService(clock);
      const metaDir = path.join(wsDir, ".zhizhang");
      await fs.mkdir(metaDir, { recursive: true });
      await fs.writeFile(
        path.join(metaDir, "root.json"),
        JSON.stringify({ format: "zhizhang/2.0", id: "ws-old" }),
      );
      const ws1 = createWorkspaceService({ locks: locks1, clock });
      const s1 = await ws1.open(wsDir);
      assert.equal(s1.readonly, false);
      const upgraded = JSON.parse(await fs.readFile(path.join(metaDir, "root.json"), "utf8"));
      assert.equal(upgraded.format, FORMAT_VERSION);

      // 另一实例进入只读后接管
      const ws2 = createWorkspaceService({ locks: locks2, clock });
      const s2 = await ws2.open(wsDir);
      assert.equal(s2.readonly, true);
      assert.ok(s2.owner);
      const taken = await ws2.takeOver(s2.owner);
      assert.equal(taken.readonly, false);
      await ws2.release();
      await ws1.release();
    });

    const bibleRes = await executeTool(
      bibleTool,
      {
        entryType: "entity",
        entityKind: "character",
        name: "林深",
        summary: "沉默寡言的旧码头守夜人",
        locked: ["绝不主动害人"],
      },
      {},
    );
    assert.equal(bibleRes.ok, true);
    const { ok: _ok1, ...bibleVal } = bibleRes;
    assert.equal(bibleVal.proposal.kind, "fanqie.bible");
    assert.equal(bibleVal.proposal.title, "写入设定集：林深");

    // 验证 thread / state / outline / chapter / work_settings 全部提案工具
    const threadRes = await executeTool(
      bibleTool,
      { entryType: "thread", threadTitle: "旧码头铁盒", openedChapter: 2, plannedPayoff: 18 },
      {},
    );
    assert.equal(threadRes.ok, true);
    assert.equal(threadRes.proposal.kind, "fanqie.bible");

    const stateRes = await executeTool(
      bibleTool,
      { entryType: "state", entityId: "林深", field: "伤势", value: "左臂划伤", openedChapter: 3 },
      {},
    );
    assert.equal(stateRes.ok, true);

    const outlineTool = fTools.find((t) => t.name === "fanqie_propose_outline");
    const outlineRes = await executeTool(
      outlineTool,
      {
        position: 5,
        title: "暴雨突袭",
        synopsis: "码头停电",
        conflict: "内外夹击",
        hook: "陌生人登船",
      },
      {},
    );
    assert.equal(outlineRes.ok, true);
    assert.equal(outlineRes.proposal.kind, "fanqie.outline");

    const chapterTool = fTools.find((t) => t.name === "fanqie_propose_chapter");
    const chapterRes = await executeTool(
      chapterTool,
      { chapterId: "ch-005", title: "暴雨突袭" },
      {},
    );
    assert.equal(chapterRes.ok, true);
    assert.equal(chapterRes.proposal.kind, "fanqie.chapter");

    const settingsTool = fTools.find((t) => t.name === "fanqie_propose_work_settings");
    const settingsRes = await executeTool(
      settingsTool,
      { targetWords: 3200, dailyTargetChars: 6000, grade: "standard" },
      {},
    );
    assert.equal(settingsRes.ok, true);
    assert.equal(settingsRes.proposal.kind, "fanqie.work.settings");

    const tTools = toutiaoModule.tools("assistant", { mode: "toutiao", path: "/tmp/article" });
    const srcTool = tTools.find((t) => t.name === "toutiao_propose_source");
    assert.ok(srcTool, "应注册 toutiao_propose_source 工具");
    assert.equal(srcTool.readonly, true);
    const srcRes = await executeTool(
      srcTool,
      { title: "社保新规摘要", content: "2026年多地调整灵活就业参保口径。" },
      {},
    );
    assert.equal(srcRes.ok, true);
    const { ok: _ok2, ...srcVal } = srcRes;
    assert.equal(srcVal.proposal.kind, "toutiao.source");

    const projected = toChatMessages([
      { role: "user", id: "u1", text: "帮我把林深加入设定集", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "已为你整理好设定卡，确认后即可写入：",
        toolCalls: [{ id: "c1", name: "fanqie_propose_bible", args: {} }],
        at: 2,
      },
      {
        role: "tool",
        id: "r1",
        callId: "c1",
        name: "fanqie_propose_bible",
        text: JSON.stringify(bibleVal),
        isError: false,
        at: 3,
      },
    ]);
    assert.equal(projected.length, 2);
    assert.equal(projected[1].proposals?.length, 1);
    assert.equal(projected[1].proposals[0].title, "写入设定集：林深");
    assert.equal(projected[1].tools?.[0]?.summary, "写入设定集：林深");
  });
});
