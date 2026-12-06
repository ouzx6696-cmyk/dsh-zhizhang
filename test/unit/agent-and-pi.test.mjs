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
const { buildUserTurnText } = await importTs("packages/agent/src/prompt.ts");
const { compactConversation } = await importTs("packages/agent/src/compact.ts");

let cached;
const desktop = () => (cached ??= importBundle("test/support/desktop-entry.ts"));
const ROOT = process.cwd();
const TARGET = { mode: "fanqie", path: "/tmp/pi-kernel-work" };

function makeSimpleModeSpec(extraTools = [], options = {}) {
  return {
    mode: "fanqie",
    systemRules: ["遵循番茄长篇创作规范。"],
    tools: () => extraTools,
    subagents: () => ({
      drafter: {
        kind: "drafter",
        title: "起稿专家",
        tier: "primary",
        systemPrompt: "你是番茄起稿专家，直接输出正文。",
        allowedTools: [],
        maxRounds: 4,
      },
      reviewer: {
        kind: "reviewer",
        title: "审稿专家",
        tier: "primary",
        systemPrompt: "你是审稿专家，给出可执行修订清单。",
        allowedTools: [],
        maxRounds: 4,
      },
    }),
    buildWorkAnchor: async () => options.anchor ?? "【作品静态锚点】测试长篇 · 悬疑快爽",
    ...(options.delta ? { buildDeltaSnapshot: options.delta } : {}),
  };
}

function makeGateway() {
  return desktop().then(({ createConcurrencyLimiter }) =>
    createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 }),
  );
}

test("buildUserTurnText 注入 /技能指令、划词选区、@引用上下文与 <workspace_delta>", () => {
  const msg = buildUserTurnText({
    text: "看看这段节奏",
    skillCommand: "/review",
    focus: {
      workTitle: "云海闻铃",
      chapter: "ch-003",
      title: "夜探青崖",
      selection: {
        text: "风灯熄灭的那一刻，铜铃忽然无风自鸣。",
        paragraphStart: 4,
        paragraphEnd: 5,
      },
      mentions: [{ kind: "chapter", id: "ch-001", label: "雨夜开篇" }],
    },
    workspaceDelta: "新增章节 ch-003（字数 3200）",
  });
  assert.ok(msg.includes("/review"));
  assert.ok(msg.includes("ch-003"));
  assert.ok(msg.includes("风灯熄灭的那一刻"));
  assert.ok(msg.includes("@章节:雨夜开篇(ch-001)"));
  assert.ok(msg.includes("<workspace_delta>"));
  assert.ok(msg.includes("新增章节 ch-003"));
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

    await store.record(dir, [edit], { chapter: "ch-004", nowIso: clock.iso(), proposeOnly: false });
    assert.equal((await store.read(dir)).patterns[0].status, "dismissed");
  });
});

test("compactConversation 在树状会话内安全跳过短历史，并保护当前活跃用户轮不被清空", async () => {
  await withTempDir("zz-compact-tree-", async (dir) => {
    const clock = createFakeClock(1000);
    const { createConversationStore, appendMessage, activeMessages } = await desktop();
    const gw = await makeGateway(clock);
    const store = createConversationStore(dir, clock);
    let called = false;
    const conv = await store.create(TARGET);
    appendMessage(conv, { id: "m1", role: "user", text: "你好", at: 1 });
    appendMessage(conv, { id: "m2", role: "assistant", text: "你好", toolCalls: [], at: 2 });
    await store.save(conv);
    const skipped = await compactConversation(
      {
        clock,
        store,
        limiter: () => gw,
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
    assert.equal(skipped.summary, "");
    assert.equal(skipped.tokensAfter, skipped.tokensBefore);

    // 活跃用户轮保护
    const conv2 = await store.create(TARGET);
    appendMessage(conv2, { id: "u0", role: "user", text: "第一轮历史", at: 1 });
    appendMessage(conv2, { id: "a0", role: "assistant", text: "好的", toolCalls: [], at: 2 });
    appendMessage(conv2, { id: "u1", role: "user", text: "当前问题", at: 3 });
    appendMessage(conv2, {
      id: "a1",
      role: "assistant",
      text: "",
      toolCalls: [{ id: "tc1", name: "read", args: {} }],
      at: 4,
    });
    appendMessage(conv2, {
      id: "r1",
      role: "tool",
      callId: "tc1",
      name: "read",
      text: "正".repeat(25_000),
      isError: false,
      at: 5,
    });
    await store.save(conv2);
    let compactPrompt = "";
    await compactConversation(
      {
        clock,
        store,
        limiter: () => gw,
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
      conv2,
      "fanqie:test",
      "system",
    );
    assert.ok(!compactPrompt.includes("当前问题"));
    const afterMsgs = activeMessages(conv2);
    assert.ok(afterMsgs.some((m) => m.role === "user" && m.text === "当前问题"));
    assert.ok(afterMsgs.some((m) => m.role === "tool" && m.callId === "tc1"));
  });
});

describe("PI Agent 内核：KV-Cache 前缀稳定性、Shared-Prefix Fan-Out、PI Tree 与 Steer", () => {
  it("resolvePiProviderId, repairOrphanedToolCalls, toChatMessages, shouldEnableReasoning", async () => {
    const { resolvePiProviderId, repairOrphanedToolCalls, toChatMessages, shouldEnableReasoning } =
      await desktop();
    assert.equal(resolvePiProviderId("kimi"), "moonshotai-cn");
    assert.equal(resolvePiProviderId("qwen"), "qwen-token-plan-cn");
    assert.equal(resolvePiProviderId("glm"), "zai-coding-cn");
    assert.equal(resolvePiProviderId("gemini"), "google");
    assert.equal(resolvePiProviderId("claude"), "anthropic");

    assert.equal(shouldEnableReasoning("deepseek-reasoner", undefined, undefined), true);
    assert.equal(shouldEnableReasoning("qwen-max", false, "low"), true);
    assert.equal(shouldEnableReasoning("qwen-max", false, "off"), false);
    assert.equal(shouldEnableReasoning("plain-chat", undefined, undefined), false);

    const repaired = repairOrphanedToolCalls([
      { role: "user", id: "u1", text: "读一下第一章", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "",
        at: 2,
        toolCalls: [
          { id: "c1", name: "chapter_read", args: { chapterId: "ch-001" } },
          { id: "c2", name: "bible_query", args: {} },
        ],
      },
      {
        role: "tool",
        id: "r1",
        callId: "c1",
        name: "chapter_read",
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
  });

  it("4层 KV-Cache 前缀字节稳定：多轮工具 + skill_load + workspace_delta 期间 system 与 tools 逐字节恒定", async () => {
    const { createSessionManager, createConversationStore } = await desktop();
    await withTempDir("zz-kv-prefix-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      const seenRequests = [];
      let deltaCounter = 0;

      const assistantPort = {
        async turn(req, _signal, on) {
          seenRequests.push({
            system: req.system,
            toolNames: req.tools.map((t) => t.name),
            toolJson: JSON.stringify(req.tools),
            cacheRetention: req.cacheRetention,
            messages: req.messages.map((m) => ({ role: m.role, text: m.text })),
          });
          if (seenRequests.length === 1) {
            return {
              text: "先按需加载写章技能。",
              toolCalls: [
                { id: "tc-skill", name: "skill_load", args: { skillId: "write-chapter" } },
              ],
              usage: { input: 1000, cachedInput: 0, cacheWrite: 1000, output: 40 },
              cost: 0.01,
            };
          }
          on({ type: "text_delta", delta: "已完成第一轮回复。" });
          return {
            text: "已完成第一轮回复。",
            toolCalls: [],
            usage: { input: 200, cachedInput: 1000, cacheWrite: 0, output: 50 },
            cost: 0.005,
          };
        },
      };

      const events = [];
      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => assistantPort,
        bindingForTier: () => ({
          connection: "conn-1",
          model: "claude-sonnet",
          contextWindow: 128_000,
          maxTokens: 4096,
          cacheRetention: "long",
        }),
        modeSpec: () =>
          makeSimpleModeSpec([], {
            anchor: "【冻结作品锚点】不可在会话中途变动",
            delta: async () => {
              deltaCounter += 1;
              return {
                hash: `fp-${deltaCounter}`,
                text: `第 ${deltaCounter} 次增量变动`,
              };
            },
          }),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({
          workspaceRoot: dir,
          readonly: false,
          skillRoots: { builtinDir: path.join(ROOT, "packages/fanqie/skills") },
          host: {
            navigate: () => {},
            stageArtifact: () => {},
            suggestPatch: () => {},
            spawnSubagent: async () => {
              throw new Error("unused");
            },
          },
        }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "短句利落",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: (ev) => events.push(ev),
      });

      await manager.send(TARGET, { text: "写第一章" });
      await manager.idle(TARGET);
      // 第二轮即使磁盘发生变更，system 前缀仍冻结字节一致，仅在 user 尾部附加 <workspace_delta>
      await manager.send(TARGET, { text: "继续优化第二段" });
      await manager.idle(TARGET);

      assert.equal(seenRequests.length, 3);
      assert.equal(seenRequests[0].system, seenRequests[1].system);
      assert.equal(seenRequests[1].system, seenRequests[2].system);
      assert.equal(seenRequests[0].toolJson, seenRequests[1].toolJson);
      assert.equal(seenRequests[1].toolJson, seenRequests[2].toolJson);
      // 工具列表严格字典序排序，确保 KV-Cache 确定性
      const sortedNames = [...seenRequests[0].toolNames].sort((a, b) => a.localeCompare(b));
      assert.deepEqual(seenRequests[0].toolNames, sortedNames);
      assert.equal(seenRequests[0].cacheRetention, "long");
      // 第二轮用户消息带入 <workspace_delta>
      assert.ok(seenRequests[2].messages.at(-1).text.includes("<workspace_delta>"));
      // skill_loaded 与 cache_stats 事件均已发出
      assert.ok(
        events.some(
          (e) =>
            e.kind === "session" &&
            e.event.type === "skill_loaded" &&
            e.event.skillId === "write-chapter",
        ),
      );
      const cacheEv = events
        .filter((e) => e.kind === "session" && e.event.type === "cache_stats")
        .at(-1);
      assert.ok(cacheEv && cacheEv.event.telemetry.cachedTokens >= 1000);
      await manager.dispose();
    });
  });

  it("Shared-Prefix Fan-Out：并行 drafter 分支共享完全一致的 system 与 tools 前缀，并汇总多路结果", async () => {
    const { createSessionManager, createConversationStore } = await desktop();
    await withTempDir("zz-fanout-shared-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      const subagentCalls = [];
      let leadTurns = 0;

      const assistantPort = {
        async turn(req) {
          if (req.system.includes("你是番茄起稿专家")) {
            subagentCalls.push({
              system: req.system,
              toolsJson: JSON.stringify(req.tools),
              user: req.messages[0]?.text ?? "",
            });
            return {
              text: `路线草稿完成：${subagentCalls.length}`,
              toolCalls: [],
              usage: { input: 100, cachedInput: subagentCalls.length === 1 ? 0 : 900, output: 60 },
              cost: 0.002,
            };
          }
          leadTurns += 1;
          if (leadTurns === 1) {
            return {
              text: "启动双路线并行起稿。",
              toolCalls: [
                {
                  id: "tc-sub",
                  name: "subagent_run",
                  args: {
                    kind: "drafter",
                    task: "为第 1 章并行写两条不同开篇路线",
                    sharedContext: "【字节冻结共享上下文】第1章细纲与前情摘要。",
                    branches: [
                      { id: "route-a", label: "强压开局", directive: "直接冲突开场" },
                      { id: "route-b", label: "悬疑铺垫", directive: "异常物证切入" },
                    ],
                  },
                },
              ],
              usage: { input: 300, cachedInput: 0, output: 30 },
              cost: 0.003,
            };
          }
          return {
            text: "双路线均已暂存完毕，可在对照视图切换。",
            toolCalls: [],
            usage: { input: 200, cachedInput: 300, output: 30 },
            cost: 0.002,
          };
        },
      };

      const events = [];
      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => assistantPort,
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({
          workspaceRoot: dir,
          readonly: false,
          skillRoots: { builtinDir: path.join(ROOT, "packages/fanqie/skills") },
          host: {
            navigate: () => {},
            stageArtifact: () => {},
            suggestPatch: () => {},
            spawnSubagent: async () => {
              throw new Error("overridden");
            },
          },
        }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "flow",
        fanOutStaggerMs: 0,
        emit: (ev) => events.push(ev),
      });

      await manager.send(TARGET, { text: "给我两条开篇路线" });
      await manager.idle(TARGET);

      assert.equal(subagentCalls.length, 2);
      // 关键断言：两条并行分支的 system 与 tools 必须逐字节完全一致（命中 KV-Cache！）
      assert.equal(subagentCalls[0].system, subagentCalls[1].system);
      assert.equal(subagentCalls[0].toolsJson, subagentCalls[1].toolsJson);
      assert.ok(subagentCalls[0].system.includes("【字节冻结共享上下文】"));
      assert.ok(subagentCalls[0].user.includes("强压开局"));
      assert.ok(subagentCalls[1].user.includes("悬疑铺垫"));
      assert.ok(events.some((e) => e.kind === "session" && e.event.type === "subagent"));
      await manager.dispose();
    });
  });

  it("PI Tree 分叉（fork + 分支切换）与 Mid-Stream Steering（执行中实时纠偏）", async () => {
    const { createSessionManager, createConversationStore, defineTool, obj } = await desktop();
    await withTempDir("zz-tree-steer-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      let releaseTool;
      const toolStarted = new Promise((resolve) => {
        releaseTool = resolve;
      });
      let finishTool;
      const toolHold = new Promise((resolve) => {
        finishTool = resolve;
      });

      const slowTool = defineTool({
        name: "slow_probe",
        description: "阻塞等待纠偏注入",
        params: obj({}),
        roles: ["lead"],
        readonly: true,
        async run() {
          releaseTool();
          await toolHold;
          return { probe: "ok" };
        },
      });

      const seenMsgsPerTurn = [];
      let round = 0;
      const assistantPort = {
        async turn(req) {
          seenMsgsPerTurn.push(req.messages.map((m) => `${m.role}:${m.text}`));
          round += 1;
          if (round === 1) {
            return {
              text: "开始检查。",
              toolCalls: [{ id: "tc-slow", name: "slow_probe", args: {} }],
              usage: { input: 20, cachedInput: 0, output: 10 },
              cost: 0,
            };
          }
          return {
            text: `第 ${round} 轮回复完成`,
            toolCalls: [],
            usage: { input: 30, cachedInput: 20, output: 10 },
            cost: 0,
          };
        },
      };

      const events = [];
      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => assistantPort,
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([slowTool]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: (ev) => events.push(ev),
      });

      await manager.send(TARGET, { text: "先查一下设定" });
      await toolStarted;
      // 在工具执行期间发出实时纠偏
      await manager.steer(TARGET, "顺便把冲突再提早一拍");
      finishTool();
      await manager.idle(TARGET);

      // 第二轮模型调用必须看到注入的纠偏消息
      assert.ok(seenMsgsPerTurn[1].some((line) => line.includes("顺便把冲突再提早一拍")));
      assert.ok(events.some((e) => e.kind === "session" && e.event.type === "steered"));

      // 在首条用户消息处分叉并开启另一条分支
      const beforeFork = await manager.view(TARGET);
      const firstUserId = beforeFork.messages[0].id;
      const forkedView = await manager.fork(TARGET, firstUserId, "分支B-暗黑路线");
      assert.equal(forkedView.messages.length, 1);
      assert.ok(forkedView.branches.some((b) => b.label === "分支B-暗黑路线"));

      await manager.send(TARGET, { text: "改走暗黑反转线" });
      await manager.idle(TARGET);
      const branchBView = await manager.view(TARGET);
      assert.ok(branchBView.messages.some((m) => m.text.includes("改走暗黑反转线")));
      assert.equal(
        branchBView.messages.some((m) => m.text.includes("顺便把冲突再提早一拍")),
        false,
      );
      await manager.dispose();
    });
  });

  it("SessionManager 流式推送 thinking_delta，在限流/溢出自动恢复，且 stop 竞态可安全中止", async () => {
    const { createSessionManager, createConversationStore, AppError } = await desktop();
    await withTempDir("zz-pi-session-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      const events = [];
      let callCount = 0;

      const assistantPort = {
        async turn(req, _signal, on) {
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

      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => assistantPort,
        bindingForTier: () => ({
          connection: "conn-1",
          model: "claude-sonnet",
          contextWindow: 128_000,
          maxTokens: 4096,
          thinking: "high",
          temperature: 0.35,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: (ev) => events.push(ev),
      });

      await manager.send(TARGET, { text: "第一轮提问" });
      await manager.idle(TARGET);
      assert.deepEqual(
        events
          .filter((e) => e.kind === "session" && e.event.type === "thinking_delta")
          .map((e) => e.event.delta),
        ["推演思路A", "→推演思路B"],
      );
      assert.equal((await manager.view(TARGET)).task?.cachedTokens, 240);

      await manager.send(TARGET, { text: "触发溢出测试" });
      await manager.idle(TARGET);
      assert.equal(
        events.filter((e) => e.kind === "session" && e.event.type === "compacted").length,
        1,
      );
      await manager.dispose();
    });

    // stop 竞态取消
    await withTempDir("zz-stop-race-", async (convDir) => {
      const clock = createFakeClock(Date.UTC(2026, 4, 15, 13, 0, 0));
      const gw = await makeGateway(clock);
      let markTurnStarted;
      const turnStarted = new Promise((resolve) => {
        markTurnStarted = resolve;
      });
      const events = [];
      const manager = createSessionManager({
        clock,
        store: createConversationStore(convDir, clock),
        limiter: () => gw,
        port: () => ({
          async turn(_req, signal) {
            markTurnStarted();
            return await new Promise((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(new AppError("run.stopped", "cancelled")),
                { once: true },
              );
            });
          },
        }),
        bindingForTier: () => ({
          connection: "conn-1",
          model: "claude-sonnet",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: convDir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: (ev) => events.push(ev),
      });

      await manager.send(TARGET, { text: "E2E-HOLD" });
      await turnStarted;
      await manager.stop(TARGET);
      assert.deepEqual(manager.running(), []);
      assert.ok(
        events.some(
          (e) => e.kind === "session" && e.event.type === "end" && e.event.reason === "cancelled",
        ),
      );
      await manager.dispose();
    });
  });

  it("piModelCatalog、createSseHub、propose_mutation 与 MCP 严格隔离", async () => {
    const {
      piModelCatalog,
      createSseHub,
      toChatMessages,
      fanqieModule,
      toutiaoModule,
      executeTool,
      createFanqieMcpServer,
      contextTokens,
      createWorkspaceService,
      createLockService,
      FORMAT_VERSION,
    } = await desktop();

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
      on: () => mockRes,
    };
    hub.add(mockReq, mockRes);
    mockRes.writableLength = 300_000;
    hub.broadcast({ kind: "running", rows: [] });
    assert.equal(destroyed, true);
    assert.equal(hub.size(), 0);

    const fTools = fanqieModule.tools("lead", { mode: "fanqie", path: "/tmp/work" });
    const mutTool = fTools.find((t) => t.name === "propose_mutation");
    assert.ok(mutTool);
    assert.equal(mutTool.readonly, true);
    assert.equal(mutTool.hostOnly, true);

    const badRes = await executeTool(mutTool, { kind: "bible.upsert", bibleEntries: [] }, {});
    assert.equal(badRes.ok, false);
    assert.equal(badRes.code, "input.invalid");

    const mcp = createFanqieMcpServer({ workPath: "/tmp/work" });
    const mcpNames = new Set(mcp.tools.map((t) => t.name));
    for (const forbidden of ["draft_stage", "plan_stage", "patch_propose", "propose_mutation"]) {
      assert.equal(mcpNames.has(forbidden), false, `MCP 不应暴露高权/写工具: ${forbidden}`);
    }

    const baseTokens = contextTokens("sys", []);
    const withToolsTokens = contextTokens(
      "sys",
      [],
      [{ name: "t1", description: "desc", parameters: { type: "object", properties: {} } }],
    );
    assert.ok(withToolsTokens > baseTokens);

    // WorkspaceService 打开、只读接管
    await withTempDir("zz-ws-v4-", async (wsDir) => {
      const clock = createFakeClock(5000);
      const ws1 = createWorkspaceService({ locks: createLockService(clock), clock });
      const s1 = await ws1.open(wsDir);
      assert.equal(s1.readonly, false);
      const rootMeta = JSON.parse(
        await fs.readFile(path.join(wsDir, ".zhizhang", "root.json"), "utf8"),
      );
      assert.equal(rootMeta.format, FORMAT_VERSION);

      const ws2 = createWorkspaceService({ locks: createLockService(clock), clock });
      const s2 = await ws2.open(wsDir);
      assert.equal(s2.readonly, true);
      const taken = await ws2.takeOver(s2.owner);
      assert.equal(taken.readonly, false);
      await ws2.release();
      await ws1.release();
    });

    const bibleRes = await executeTool(
      mutTool,
      {
        kind: "bible.upsert",
        bibleEntries: [
          {
            entryType: "entity",
            entityKind: "character",
            name: "林深",
            summary: "沉默寡言的旧码头守夜人",
            locked: ["绝不主动害人"],
          },
        ],
      },
      {},
    );
    assert.equal(bibleRes.ok, true);
    const { ok: _ok1, ...bibleVal } = bibleRes;
    assert.equal(bibleVal.proposal.kind, "fanqie.bible");

    const tTools = toutiaoModule.tools("lead", { mode: "toutiao", path: "/tmp/article" });
    const ttMut = tTools.find((t) => t.name === "tt_propose_mutation");
    assert.ok(ttMut);
    const srcRes = await executeTool(
      ttMut,
      {
        kind: "source.register",
        title: "社保新规摘要",
        content: "2026年多地调整灵活就业参保口径。",
      },
      {},
    );
    assert.equal(srcRes.ok, true);
    assert.equal(srcRes.proposal.kind, "toutiao.source");

    const projected = toChatMessages([
      { role: "user", id: "u1", text: "帮我把林深加入设定集", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "已为你整理好设定卡：",
        toolCalls: [{ id: "c1", name: "propose_mutation", args: {} }],
        at: 2,
      },
      {
        role: "tool",
        id: "r1",
        callId: "c1",
        name: "propose_mutation",
        text: JSON.stringify(bibleVal),
        isError: false,
        at: 3,
      },
    ]);
    assert.equal(projected.length, 2);
    assert.equal(projected[1].proposals?.length, 1);
    assert.equal(projected[1].proposals[0].kind, "fanqie.bible");

    // Wave 1 regression: subagent branches + artifacts + proposals projection & safe compact split
    const subProjected = toChatMessages([
      { role: "user", id: "u1", text: "生成双版本", at: 1 },
      {
        role: "assistant",
        id: "a1",
        text: "",
        toolCalls: [{ id: "c-sub", name: "subagent_run", args: {} }],
        at: 2,
      },
      {
        role: "tool",
        id: "r-sub",
        callId: "c-sub",
        name: "subagent_run",
        text: JSON.stringify({
          subagent: {
            kind: "drafter",
            summary: "两条分支已完成暂存",
            branches: [
              { label: "快爽线", ok: true, summary: "分支一", candidateId: "cand-a" },
              { label: "悬念线", ok: true, summary: "分支二", candidateId: "cand-b" },
            ],
            artifacts: [
              { kind: "candidate", id: "cand-a", title: "候选稿 A", chapterId: "ch-001" },
            ],
            proposals: [bibleVal.proposal],
          },
        }),
        isError: false,
        at: 3,
      },
    ]);
    assert.equal(subProjected[1].subagents?.length, 1);
    assert.equal(subProjected[1].subagents[0].branches?.[0].candidateId, "cand-a");
    assert.equal(subProjected[1].artifacts?.length, 1);
    assert.equal(subProjected[1].proposals?.length, 1);

    const deskMod = await desktop();
    const { compactConversation } = deskMod;
    await withTempDir("zz-compact-split-", async (cDir) => {
      const clock = createFakeClock();
      const store = deskMod.createConversationStore(cDir, clock);
      const conv = await store.create({ mode: "fanqie", path: path.join(cDir, "work") });
      const long = "字".repeat(400);
      deskMod.appendMessage(conv, { id: "u1", role: "user", text: long, at: 1 });
      deskMod.appendMessage(conv, {
        id: "a1",
        role: "assistant",
        text: "",
        toolCalls: [{ id: "tc1", name: "work_read", args: {} }],
        at: 2,
      });
      deskMod.appendMessage(conv, {
        id: "t1",
        role: "tool",
        callId: "tc1",
        name: "work_read",
        text: long,
        isError: false,
        at: 3,
      });
      deskMod.appendMessage(conv, {
        id: "a2",
        role: "assistant",
        text: "",
        toolCalls: [{ id: "tc2", name: "chapter_read", args: {} }],
        at: 4,
      });
      deskMod.appendMessage(conv, {
        id: "t2",
        role: "tool",
        callId: "tc2",
        name: "chapter_read",
        text: "最新章节结果",
        isError: false,
        at: 5,
      });
      await store.save(conv);
      const gw = await makeGateway(clock);
      const compacted = await compactConversation(
        {
          clock,
          store,
          limiter: () => gw,
          port: () => ({
            stream: async () => ({
              text: "摘要",
              usage: { input: 10, output: 5, cachedInput: 0 },
              cost: 0,
            }),
            turn: async () => ({
              text: "摘要",
              toolCalls: [],
              usage: { input: 10, output: 5, cachedInput: 0 },
              cost: 0,
            }),
          }),
          binding: () => ({
            connection: "c1",
            model: "fast-model",
            maxTokens: 1024,
            contextWindow: 8000,
          }),
          context: () => ({ keepRecentTokens: 120, compactThreshold: 0.7 }),
          nextId: (p) => `${p}-x`,
          emit: () => {},
        },
        conv,
        "fanqie:/work",
        "系统规则前缀",
        { force: true },
      );
      assert.ok(compacted.summary.includes("【结构化创作压缩账单 · 第 1 纪元】"));
      assert.ok(compacted.summary.includes("摘要"));
      assert.equal(conv.compactionState?.epoch, 1);
      const active = deskMod.activeMessages(conv);
      const nonSummary = active.filter((n) => n.role !== "summary");
      assert.ok(nonSummary.length >= 2);
      assert.notEqual(nonSummary[0].role, "tool", "切分后首条非摘要消息不能是孤立 tool");
    });
  });

  it("同书多会话独立运行槽隔离：并发互不阻塞、定向停止与会话治理", async () => {
    const { createSessionManager, createConversationStore, defineTool, obj } = await desktop();
    await withTempDir("zz-v41-multi-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      let releaseA;
      let markAStarted;
      const aStarted = new Promise((r) => {
        markAStarted = r;
      });
      const blockA = new Promise((r) => {
        releaseA = r;
      });
      const slowA = defineTool({
        name: "slow_a",
        description: "阻塞会话A",
        params: obj({}),
        roles: ["lead"],
        readonly: true,
        async run(_input, ctx) {
          markAStarted();
          await Promise.race([
            blockA,
            new Promise((resolve) =>
              ctx.signal?.addEventListener("abort", resolve, { once: true }),
            ),
          ]);
          return { sessionId: ctx.sessionId, tag: "A" };
        },
      });
      const fastB = defineTool({
        name: "fast_b",
        description: "快速会话B",
        params: obj({}),
        roles: ["lead"],
        readonly: true,
        async run(_input, ctx) {
          return { sessionId: ctx.sessionId, tag: "B" };
        },
      });

      const port = {
        async turn(req) {
          const allText = req.messages.map((m) => m.text).join("\n");
          const hasTool = req.messages.some((m) => m.role === "tool");
          if (allText.includes("任务A") && !hasTool) {
            return {
              text: "",
              toolCalls: [{ id: "tc-a", name: "slow_a", args: {} }],
              usage: { input: 50, cachedInput: 0, output: 10 },
              cost: 0,
            };
          }
          if (allText.includes("任务B") && !hasTool) {
            return {
              text: "",
              toolCalls: [{ id: "tc-b", name: "fast_b", args: {} }],
              usage: { input: 50, cachedInput: 0, output: 10 },
              cost: 0,
            };
          }
          return {
            text: allText.includes("任务B") ? "会话B独立完成" : "会话A完成",
            toolCalls: [],
            usage: { input: 60, cachedInput: 0, output: 20 },
            cost: 0,
          };
        },
      };

      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => port,
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([slowA, fastB]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });

      const convA = await manager.newConversation(TARGET, { title: "起草席A", kind: "write" });
      const convB = await manager.newConversation(TARGET, { title: "审稿席B", kind: "review" });

      await manager.send(TARGET, { conversationId: convA.id, text: "执行任务A" });
      await aStarted;

      // 会话 A 仍在运行，切换到会话 B 并独立跑完完整回合，完全不阻塞
      const viewB0 = await manager.view(TARGET, { conversationId: convB.id });
      assert.equal(viewB0.conversationId, convB.id);
      assert.equal(viewB0.busy, false);

      await manager.send(TARGET, { conversationId: convB.id, text: "执行任务B" });
      await manager.idle(TARGET, convB.id);

      const viewB1 = await manager.view(TARGET, { conversationId: convB.id });
      assert.ok(viewB1.messages.some((m) => m.text.includes("会话B独立完成")));

      const listWhileABusy = await manager.list(TARGET);
      assert.equal(listWhileABusy.find((c) => c.id === convA.id)?.busy, true);
      assert.equal(listWhileABusy.find((c) => c.id === convB.id)?.busy ?? false, false);
      assert.ok(manager.running().some((r) => r.conversationId === convA.id));

      // 禁止删除运行中的会话 A
      await assert.rejects(
        () => manager.manage(TARGET, { conversationId: convA.id, action: "delete" }),
        /正在运行/,
      );
      await assert.rejects(
        () => manager.manage(TARGET, { conversationId: convA.id, action: "rename", title: "冲突" }),
        /正在运行/,
      );

      // 无参 stop(TARGET) 即使当前焦点在空闲会话 B，也必须中止后台运行中的会话 A
      await manager.stop(TARGET);
      releaseA();
      await manager.idle(TARGET, convA.id);

      // 会话治理：重命名、归档、删除（且删除当前会话后 current.json 重指到剩余会话，绝不复活旧 ID）
      const renamed = await manager.manage(TARGET, {
        conversationId: convB.id,
        action: "rename",
        title: "审稿精修席",
      });
      assert.equal(renamed.find((c) => c.id === convB.id)?.title, "审稿精修席");
      const archived = await manager.manage(TARGET, {
        conversationId: convB.id,
        action: "archive",
        archived: true,
      });
      assert.equal(archived.find((c) => c.id === convB.id)?.archived, true);
      await manager.view(TARGET, { conversationId: convA.id });
      const afterDel = await manager.manage(TARGET, {
        conversationId: convA.id,
        action: "delete",
      });
      assert.equal(
        afterDel.some((c) => c.id === convA.id),
        false,
      );
      const afterDelView = await manager.view(TARGET);
      assert.notEqual(afterDelView.conversationId, convA.id, "删除当前会话后不得复活已删 ID");
      assert.equal(afterDelView.conversationId, convB.id);

      await manager.dispose();
    });
  });

  it("结构化纪元压缩：零丢失确定性事实、折叠长工具结果、CoW ID 保留与跨会话 Handoff", async () => {
    const deskMod = await desktop();
    const {
      compactConversation,
      createSessionManager,
      createConversationStore,
      appendMessage,
      activeMessages,
    } = deskMod;
    await withTempDir("zz-v41-compact-", async (dir) => {
      const clock = createFakeClock(1_700_000_000_000);
      const store = createConversationStore(dir, clock);
      const gw = await makeGateway(clock);
      const conv = await store.create(TARGET, { title: "第12章精修", kind: "write" });

      appendMessage(conv, { id: "u1", role: "user", text: "按第12章大纲开写", at: 1 });
      appendMessage(conv, {
        id: "a1",
        role: "assistant",
        text: "",
        toolCalls: [
          { id: "tc-sk", name: "skill_load", args: { name: "write-chapter" } },
          { id: "tc-ctx", name: "context_build", args: { chapterId: "ch-012" } },
          { id: "tc-st", name: "draft_stage", args: { chapterId: "ch-012" } },
          { id: "tc-pr", name: "propose_mutation", args: { kind: "bible.upsert" } },
          { id: "tc-cp", name: "session_checkpoint", args: { summary: "完成初稿" } },
        ],
        at: 2,
      });
      appendMessage(conv, {
        id: "t-sk",
        role: "tool",
        callId: "tc-sk",
        name: "skill_load",
        text: JSON.stringify({
          ok: true,
          skillId: "write-chapter",
          reference: "references/scene-voice.md",
        }),
        isError: false,
        at: 3,
      });
      appendMessage(conv, {
        id: "t-ctx",
        role: "tool",
        callId: "tc-ctx",
        name: "context_build",
        text: "超长上下文正文".repeat(350),
        isError: false,
        at: 4,
      });
      appendMessage(conv, {
        id: "t-st",
        role: "tool",
        callId: "tc-st",
        name: "draft_stage",
        text: JSON.stringify({
          ok: true,
          candidateId: "cand-ch12-a",
          chapterId: "ch-012",
          title: "夜雨封门",
        }),
        isError: false,
        at: 5,
      });
      appendMessage(conv, {
        id: "t-pr",
        role: "tool",
        callId: "tc-pr",
        name: "propose_mutation",
        text: JSON.stringify({
          ok: true,
          proposal: { id: "prop-hot-1", kind: "fanqie.bible", title: "同步热态" },
        }),
        isError: false,
        at: 6,
      });
      appendMessage(conv, {
        id: "t-cp",
        role: "tool",
        callId: "tc-cp",
        name: "session_checkpoint",
        text: JSON.stringify({
          ok: true,
          checkpoint: {
            goal: "完成第12章精修",
            completed: ["已暂存 ch-012 候选稿"],
            nextSteps: ["审校章尾钩子"],
          },
        }),
        isError: false,
        at: 7,
      });
      appendMessage(conv, { id: "u-keep", role: "user", text: "接着微调最后一段节奏", at: 8 });
      appendMessage(conv, {
        id: "a-keep",
        role: "assistant",
        text: "好的，我来调整最后一段。",
        at: 9,
      });
      conv.loadedSkills = ["write-chapter", "review-chapter"];
      await store.save(conv);

      let seenPrompt = "";
      const jsonText = JSON.stringify({
        activeTask: "精修第12章结尾钩子",
        lockedDecisions: ["沈砚左手旧伤未愈", "禁止出现解释腔"],
        continuityFacts: ["码头黑影身份待揭晓"],
        openNextSteps: ["采纳热态提案并定稿"],
      });
      const jsonPort = {
        async stream(req) {
          seenPrompt = req.messages.map((m) => m.text).join("\n");
          return { text: jsonText, usage: { input: 80, output: 40, cachedInput: 0 }, cost: 0 };
        },
        async turn(req) {
          seenPrompt = req.messages.map((m) => m.text).join("\n");
          return {
            text: jsonText,
            toolCalls: [],
            usage: { input: 80, output: 40, cachedInput: 0 },
            cost: 0,
          };
        },
      };

      const res1 = await compactConversation(
        {
          clock,
          store,
          limiter: () => gw,
          port: () => jsonPort,
          binding: () => ({
            connection: "c1",
            model: "fast-model",
            maxTokens: 1024,
            contextWindow: 8000,
          }),
          context: () => ({ keepRecentTokens: 80, compactThreshold: 0.7 }),
          nextId: (p) => `${p}-${clock.now()}`,
          emit: () => {},
        },
        conv,
        "fanqie:/work#c1",
        "系统前缀",
        { force: true },
      );

      assert.ok(seenPrompt.includes("已折叠"), "超长只读工具输出应在摘要输入中被折叠");
      assert.equal(conv.compactionState?.epoch, 1);
      assert.ok(
        conv.compactionState?.loadedSkills.some(
          (s) =>
            s.skillId === "write-chapter" && s.references.includes("references/scene-voice.md"),
        ),
      );
      assert.ok(conv.compactionState?.stagedArtifacts.some((a) => a.id === "cand-ch12-a"));
      assert.ok(conv.compactionState?.pendingProposals.some((p) => p.id === "prop-hot-1"));
      assert.equal(conv.compactionState?.checkpoint?.goal, "完成第12章精修");
      assert.ok(conv.compactionState?.lockedDecisions.includes("沈砚左手旧伤未愈"));
      assert.ok(res1.summary.includes("cand-ch12-a"));
      assert.ok(res1.summary.includes("prop-hot-1"));

      // CoW 节点 ID 保留：未共享的尾部节点保持原 ID，且保留尾部已加载技能不被覆写清空
      const keptIds = activeMessages(conv).map((n) => n.id);
      assert.ok(keptIds.includes("u-keep"));
      assert.ok(keptIds.includes("a-keep"));
      assert.ok(conv.loadedSkills?.includes("review-chapter"), "压缩不应清空尾部已加载的技能");

      // 头条 tt_draft_stage 真实返回字段 { file, title, qa } 确定性抽取回归
      const { extractDeterministicFacts } = await importTs(
        "packages/agent/src/compaction-state.ts",
      );
      const ttFacts = extractDeterministicFacts([
        {
          id: "tt-1",
          role: "tool",
          callId: "c-tt",
          name: "tt_draft_stage",
          text: JSON.stringify({
            file: "draft-02.md",
            title: "头条二稿",
            qa: { ok: true, passed: true },
          }),
          isError: false,
          at: 10,
        },
      ]);
      assert.equal(ttFacts.stagedArtifacts[0]?.id, "draft-02.md");
      assert.equal(ttFacts.stagedArtifacts[0]?.status, "质检通过");

      // 跨会话 Handoff：提炼交接胶囊并开启全新会话，且不篡改源会话 compactionEpoch
      const epochBeforeHandoff = conv.branches[0]?.compactionState?.epoch;
      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => jsonPort,
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });

      const handoff = await manager.handoff(TARGET, { conversationId: conv.id });
      assert.notEqual(handoff.conversation.id, conv.id);
      assert.ok(handoff.summary.includes("精修第12章结尾钩子"));
      const srcAfterHandoff = await manager.view(TARGET, { conversationId: conv.id });
      assert.equal(
        srcAfterHandoff.compactionEpoch,
        epochBeforeHandoff,
        "handoff 不应篡改源会话纪元",
      );
      const nextView = await manager.view(TARGET, { conversationId: handoff.conversation.id });
      assert.equal(nextView.handoffFrom?.fromConversationId, conv.id);
      assert.ok(
        nextView.messages.some((m) => m.role === "system" && m.text.includes("跨会话交接胶囊")),
      );
      await manager.dispose();
    });
  });

  it("并发冷热首次加载共用单运行槽、损坏会话记录产生告警且不裁剪、技能并集超 12 项完整保活", async () => {
    const { FORMAT_VERSION, createConversationStore, createSessionManager } = await desktop();
    const { parseConversation } = await importTs("packages/agent/src/history-parse.ts");
    const { replaceActiveBranchWithSummary } = await importTs("packages/agent/src/tree.ts");
    const { extractDeterministicFacts } = await importTs("packages/agent/src/compaction-state.ts");

    // 缺 id、未知 role 与悬空 activeLeafId 产生 parseWarnings 并回退最长分支，且禁用 pruneUnreachableNodes
    const corruptRaw = JSON.stringify({
      format: FORMAT_VERSION,
      id: "c-corrupt",
      target: { mode: "fanqie", path: "/tmp/book" },
      title: "损坏测试",
      created: "2026-12-01T00:00:00Z",
      updated: "2026-12-01T00:00:00Z",
      activeLeafId: "m-missing-leaf",
      nodes: {
        "m-1": { id: "m-1", role: "user", text: "第一句", at: 1 },
        "m-2": {
          id: "m-2",
          parentId: "m-1",
          role: "assistant",
          text: "回复",
          toolCalls: [],
          at: 2,
        },
        "m-bad-role": { id: "m-bad-role", role: "unknown_role", text: "坏节点", at: 3 },
        "m-no-id": { role: "user", text: "缺 ID", at: 4 },
        "m-orphan": { id: "m-orphan", parentId: "m-gone", role: "user", text: "孤儿", at: 5 },
      },
      branches: [],
    });
    const parsed = parseConversation(corruptRaw, "c-corrupt.json");
    assert.ok(parsed.parseWarnings && parsed.parseWarnings.length >= 2);
    assert.equal(parsed.activeLeafId, "m-2");
    replaceActiveBranchWithSummary(
      parsed,
      { id: "m-sum", role: "summary", text: "摘要", at: 10, replaced: 1 },
      [parsed.nodes["m-2"]],
      (p) => `${p}-x`,
    );
    // 因存在 parseWarnings，孤儿节点不被永久删除
    assert.ok(parsed.nodes["m-orphan"]);

    // 超过 12 个 loadedSkills 完整保活
    const manySkillMsgs = Array.from({ length: 15 }, (_, idx) => ({
      id: `t-${idx}`,
      role: "tool",
      callId: `c-${idx}`,
      name: "skill_load",
      text: JSON.stringify({ ok: true, skillId: `skill-${idx}` }),
      isError: false,
      at: idx + 1,
    }));
    const facts = extractDeterministicFacts(manySkillMsgs);
    assert.equal(facts.loadedSkills.length, 15);

    // 并发冷启动 store.current 与并发显式 store.open 仅调用一次底层 I/O 且返回同一会话
    await withTempDir("zz-p25-slot-", async (dir) => {
      const clock = createFakeClock(7000);
      const baseStore = createConversationStore(path.join(dir, "sessions"), clock);
      let currentCalls = 0;
      let openCalls = 0;
      const slowStore = {
        ...baseStore,
        async current(target) {
          currentCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return baseStore.current(target);
        },
        async open(target, id) {
          openCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return baseStore.open(target, id);
        },
      };
      const manager = createSessionManager({
        clock,
        store: slowStore,
        limiter: () => ({}),
        port: () => ({}),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const [coldA, coldB] = await Promise.all([manager.view(TARGET), manager.view(TARGET)]);
      assert.equal(currentCalls, 1);
      assert.equal(coldA.conversationId, coldB.conversationId);

      // 显式并发打开同一个磁盘未缓存会话（新建独立 manager 模拟冷槽）
      const seeded = await baseStore.create(TARGET, { title: "并发开槽" });
      await baseStore.save(seeded);
      const [warmA, warmB] = await Promise.all([
        manager.view(TARGET, { conversationId: seeded.id }),
        manager.view(TARGET, { conversationId: seeded.id }),
      ]);
      assert.equal(openCalls, 1);
      assert.equal(warmA.conversationId, seeded.id);
      assert.equal(warmB.conversationId, seeded.id);
      await manager.dispose();
    });
  });

  it("重复工具打转连续 3 轮触发早期熔断，且提案决定随会话持久化恢复", async () => {
    const { createConversationStore, createSessionManager } = await desktop();
    const { advanceLoopGuard } = await importTs("packages/agent/src/tools.ts");

    // 1. advanceLoopGuard 连续 3 次同签名熔断，参数变化即复位
    let guard = { fingerprint: "", repeats: 0 };
    const callA = [{ id: "1", name: "work_read", args: { b: 2, a: 1 } }];
    const callASame = [{ id: "2", name: "work_read", args: { a: 1, b: 2 } }];
    const callB = [{ id: "3", name: "work_read", args: { a: 2, b: 2 } }];
    guard = advanceLoopGuard(guard, callA, [false]);
    assert.equal(guard.tripped, false);
    guard = advanceLoopGuard(guard, callASame, [false]);
    assert.equal(guard.repeats, 2);
    assert.equal(guard.tripped, false);
    guard = advanceLoopGuard(guard, callB, [false]);
    assert.equal(guard.repeats, 1);
    guard = advanceLoopGuard(guard, callASame, [false]);
    guard = advanceLoopGuard(guard, callASame, [false]);
    guard = advanceLoopGuard(guard, callASame, [false]);
    assert.equal(guard.tripped, true);

    // 2. 真实 SessionManager 端到端：连续 3 轮重复工具在第 3 轮熔断并收束；proposalDecisions 落盘可恢复
    await withTempDir("zz-loop-guard-", async (dir) => {
      const clock = createFakeClock(9000);
      const store = createConversationStore(path.join(dir, "sessions"), clock);
      const gw = await makeGateway(clock);
      let roundIdx = 0;
      const manager = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => ({
          async turn(req) {
            roundIdx += 1;
            const last = req.messages[req.messages.length - 1];
            if (last?.role === "user" && last.text.includes("连续重复调用同一工具")) {
              return {
                text: "已停下重复读取，请确认后续步骤。",
                toolCalls: [],
                usage: { input: 20, cachedInput: 0, output: 10 },
                cost: 0,
              };
            }
            return {
              text: "",
              toolCalls: [{ id: `tc-${roundIdx}`, name: "work_read", args: { scope: "overview" } }],
              usage: { input: 20, cachedInput: 0, output: 10 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const sent = await manager.send(TARGET, { text: "测试熔断" });
      await manager.idle(TARGET);
      assert.equal(roundIdx, 4);
      const view1 = await manager.view(TARGET, { conversationId: sent.conversationId });
      assert.match(view1.messages[view1.messages.length - 1]?.text ?? "", /已停下重复读取/);

      await manager.manage(TARGET, {
        action: "decide_proposal",
        conversationId: sent.conversationId,
        proposalId: "prop-1",
        decision: "applied",
      });
      await manager.dispose();

      const reloaded = createConversationStore(path.join(dir, "sessions"), clock);
      const diskConv = await reloaded.open(TARGET, sent.conversationId);
      assert.equal(diskConv.proposalDecisions?.["prop-1"], "applied");
    });
  });

  it("V5 Agent 内核加固：压缩新优先保活(>16条)、压缩禁用 thinking、2-cycle 震荡拦截与空收尾兜底", async () => {
    const {
      mergeCompactionState,
      advanceLoopGuard,
      createLoopGuardState,
      createConversationStore,
      createSessionManager,
    } = await desktop();

    // 1. 纪元压缩超过 16 条决策时，保留最新决策而非静默丢弃
    const prev16 = Array.from({ length: 16 }, (_, i) => `旧决策-${i + 1}`);
    const merged = mergeCompactionState(
      JSON.stringify({
        activeTask: "推进第 40 章",
        lockedDecisions: ["最新决策-17", "最新决策-18"],
        continuityFacts: ["新线索-A"],
        openNextSteps: ["起草高潮段"],
      }),
      { loadedSkills: [], stagedArtifacts: [], pendingProposals: [] },
      {
        version: 1,
        epoch: 3,
        activeTask: "旧任务",
        scopeSummary: "",
        loadedSkills: [],
        lockedDecisions: prev16,
        stagedArtifacts: [],
        pendingProposals: [],
        continuityFacts: [],
        openNextSteps: [],
      },
    );
    assert.equal(merged.state.lockedDecisions.length, 16);
    assert.ok(merged.state.lockedDecisions.includes("最新决策-17"));
    assert.ok(merged.state.lockedDecisions.includes("最新决策-18"));
    assert.equal(merged.state.lockedDecisions.includes("旧决策-1"), false);

    // 2. 2-cycle 震荡（A→B→A→B）在第 4 轮触发熔断
    let guard = createLoopGuardState();
    const callA = [{ id: "1", name: "chapter_read", args: { id: "ch-001" } }];
    const callB = [{ id: "2", name: "quality_gate", args: { id: "ch-001" } }];
    guard = advanceLoopGuard(guard, callA, [false]);
    assert.equal(guard.tripped, false);
    guard = advanceLoopGuard(guard, callB, [false]);
    assert.equal(guard.tripped, false);
    guard = advanceLoopGuard(guard, callA, [false]);
    assert.equal(guard.tripped, false);
    guard = advanceLoopGuard(guard, callB, [false]);
    assert.equal(guard.tripped, true);

    // 3. 震荡收尾轮若模型仍返回空正文，自动补齐结构化中文汇总而非空白气泡
    await withTempDir("zz-v5-fallback-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 5, 1, 9, 0, 0));
      const gw = await makeGateway();
      let turnIdx = 0;
      const manager = createSessionManager({
        clock,
        store: createConversationStore(path.join(dir, "sessions"), clock),
        limiter: () => gw,
        port: () => ({
          async turn() {
            turnIdx += 1;
            if (turnIdx <= 4) {
              const name = turnIdx % 2 === 1 ? "tool_a" : "tool_b";
              return {
                text: "",
                toolCalls: [{ id: `tc-${turnIdx}`, name, args: {} }],
                usage: { input: 20, cachedInput: 0, output: 10 },
                cost: 0,
              };
            }
            // 收尾轮故意返回空文本 + 工具调用，测试兜底文案
            return {
              text: "",
              toolCalls: [{ id: "tc-ignored", name: "tool_a", args: {} }],
              usage: { input: 20, cachedInput: 0, output: 5 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const sent = await manager.send(TARGET, { text: "测试震荡与空白兜底" });
      await manager.idle(TARGET);
      assert.equal(turnIdx, 5);
      const view = await manager.view(TARGET, { conversationId: sent.conversationId });
      const last = view.messages[view.messages.length - 1];
      assert.ok((last?.text ?? "").includes("防打转保护"));
      await manager.dispose();
    });
  });

  it("插件化 ModeAgentSpec：拒绝未知写作模式，且自定义模式可无分支驱动内核", async () => {
    const deskMod = await desktop();
    const {
      ModeRegistry,
      isMode,
      isAppError,
      parseConversation,
      describeTarget,
      detectSkillCompatibility,
      buildStableSystemPrompt,
      createConversationStore,
      createSessionManager,
      FORMAT_VERSION,
    } = deskMod;

    assert.throws(
      () => ModeRegistry.get("podcast"),
      (err) => isAppError(err, "input.invalid"),
    );

    const badConv = JSON.stringify({
      format: FORMAT_VERSION,
      id: "c_bad",
      target: { mode: "podcast", path: "/tmp/p" },
      nodes: {},
    });
    assert.throws(
      () => parseConversation(badConv, "bad.json", { isSupportedMode: isMode }),
      (err) => isAppError(err, "storage.format_unsupported"),
    );
    await assert.rejects(
      () =>
        describeTarget(
          { mode: "podcast", path: "/tmp/p" },
          { fanqie: "/tmp/f", toutiao: "/tmp/t", library: "/tmp/l" },
        ),
      (err) => isAppError(err, "input.invalid"),
    );

    assert.equal(
      detectSkillCompatibility("user", "请调 custom_stage 暂存", ["custom_stage"]),
      "native",
    );
    assert.equal(detectSkillCompatibility("user", "仅写作指导", ["custom_stage"]), "adapted");

    await withTempDir("zz-custom-plugin-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 1, 9, 0, 0));
      const gw = await makeGateway();
      const customSpec = {
        mode: "audio",
        label: "有声剧本",
        stagingToolNames: ["audio_stage"],
        inferConversationKind: (cmd) => (cmd === "script-draft" ? "write" : undefined),
        systemRules: ["遵循有声剧本对白规范。"],
        tools: () => [],
        subagents: () => ({}),
        buildWorkAnchor: async () => "剧本锚点",
      };
      const store = createConversationStore(path.join(dir, "sessions"), clock);
      const conv = await store.create({ mode: "audio", path: dir });
      const prompt = await buildStableSystemPrompt(
        {
          modeSpec: () => customSpec,
          skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
          toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
          preferences: () => "",
          readonly: () => false,
          collaborationMode: () => "standard",
        },
        conv,
      );
      assert.match(prompt.system, /## 有声剧本模式规范/);
      await store.save(conv);

      const mgr = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => ({
          async turn() {
            return {
              text: "已按有声剧本模式完成回复。",
              toolCalls: [],
              usage: { input: 10, cachedInput: 0, output: 5 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => customSpec,
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const res = await mgr.send(
        { mode: "audio", path: dir },
        { text: "写第一场", skillCommand: "script-draft" },
      );
      await mgr.idle({ mode: "audio", path: dir });
      const view = await mgr.view(
        { mode: "audio", path: dir },
        { conversationId: res.conversationId },
      );
      assert.equal(view.kind, "write");
      await mgr.dispose();
    });
  });

  it("stopReason=length 正常长输出保留正文且不误触发压缩，仅真实窗口溢出才压缩重试", async () => {
    const deskMod = await desktop();
    const { isLengthContextOverflow, createConversationStore, createSessionManager, AppError } =
      deskMod;

    // 1. 判定函数：输出触及 maxOutput 而上下文仍有余量时返回 false；输入填满窗口致无输出空间时返回 true
    assert.equal(
      isLengthContextOverflow({ input: 12_000, cacheRead: 2000, output: 4096 }, 128_000, 4096),
      false,
    );
    assert.equal(
      isLengthContextOverflow({ input: 127_900, cacheRead: 0, output: 40 }, 128_000, 4096),
      true,
    );

    // 2. SessionManager：stopReason="length" 时完整保留长正文，不触发压缩
    await withTempDir("zz-length-preserve-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 2, 9, 0, 0));
      const gw = await makeGateway();
      let calls = 0;
      const mgr = createSessionManager({
        clock,
        store: createConversationStore(path.join(dir, "sessions"), clock),
        limiter: () => gw,
        port: () => ({
          async turn(req) {
            calls += 1;
            if (req.messages.some((m) => m.role === "user" && m.text.includes("压缩"))) {
              throw new Error("should not trigger compaction");
            }
            return {
              text: "长章节正文第一段，内容完整未丢失。",
              stopReason: "length",
              toolCalls: [],
              usage: { input: 10_000, cachedInput: 0, output: 4096 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const res = await mgr.send(TARGET, { text: "写一章长正文" });
      await mgr.idle(TARGET);
      assert.equal(calls, 1);
      const view = await mgr.view(TARGET, { conversationId: res.conversationId });
      const last = view.messages[view.messages.length - 1];
      assert.ok((last?.text ?? "").includes("长章节正文第一段，内容完整未丢失。"));
      assert.equal(view.compactionEpoch, undefined);

      // 2b. stopReason="length" 且正文为空（思考预算耗尽）也应生成显式截断提示
      let roundEmpty = 0;
      const mgrEmpty = createSessionManager({
        clock,
        store: createConversationStore(path.join(dir, "sessions-empty"), clock),
        limiter: () => gw,
        port: () => ({
          async turn() {
            roundEmpty += 1;
            return {
              text: "",
              thinking: "仅思考过程",
              stopReason: "length",
              toolCalls: [],
              usage: { input: 5_000, cachedInput: 0, output: 4096 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const resEmpty = await mgrEmpty.send(TARGET, { text: "空正文截断" });
      await mgrEmpty.idle(TARGET);
      assert.equal(roundEmpty, 1);
      const emptyView = await mgrEmpty.view(TARGET, { conversationId: resEmpty.conversationId });
      const emptyLast = emptyView.messages[emptyView.messages.length - 1];
      assert.ok((emptyLast?.text ?? "").includes("正文未能输出"));
      await mgrEmpty.dispose();
      await mgr.dispose();
    });

    // 3. 真实 model.context_overflow 仍触发自动压缩并重试成功
    await withTempDir("zz-overflow-compact-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 2, 10, 0, 0));
      const gw = await makeGateway();
      const store = createConversationStore(path.join(dir, "sessions"), clock);
      const conv = await store.create(TARGET);
      conv.frozenAnchor = "锚点";
      for (let i = 0; i < 6; i++) {
        deskMod.appendMessage(conv, {
          id: `hist-u-${i}`,
          role: "user",
          text: `历史段落 ${i} ${"字".repeat(120)}`,
          at: i + 1,
        });
        deskMod.appendMessage(conv, {
          id: `hist-a-${i}`,
          role: "assistant",
          text: `历史回复 ${i} ${"字".repeat(120)}`,
          toolCalls: [],
          at: i + 1,
        });
      }
      await store.save(conv);

      let mainTurnCalls = 0;
      let compactCalls = 0;
      const mgr = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => ({
          async turn(req) {
            if (req.tools.length === 0) {
              compactCalls += 1;
              return {
                text: "压缩纪要：前情已归档。",
                stopReason: "stop",
                toolCalls: [],
                usage: { input: 200, cachedInput: 0, output: 20 },
                cost: 0,
              };
            }
            mainTurnCalls += 1;
            if (mainTurnCalls === 1) {
              throw new AppError("model.context_overflow", "输入超出上下文窗口");
            }
            return {
              text: "压缩重试后成功完成回复。",
              stopReason: "stop",
              toolCalls: [],
              usage: { input: 100, cachedInput: 0, output: 15 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });
      const res = await mgr.send(TARGET, { conversationId: conv.id, text: "继续写作" });
      await mgr.idle(TARGET);
      assert.equal(compactCalls, 1);
      assert.equal(mainTurnCalls, 2);
      const view = await mgr.view(TARGET, { conversationId: res.conversationId });
      const last = view.messages[view.messages.length - 1];
      assert.ok((last?.text ?? "").includes("压缩重试后成功完成回复。"));
      await mgr.dispose();
    });
  });

  it("3a: /skill 斜杠命令宿主侧在 Tier 2 注入 <injected_skill>，Tier 0/1 字节恒定且 UI/压缩剥离标签", async () => {
    const deskMod = await desktop();
    const { createConversationStore, createSessionManager, stripInjectedSkillTags } = deskMod;

    await withTempDir("zz-host-inject-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 3, 9, 0, 0));
      const gw = await makeGateway();
      const recordedRequests = [];
      const emittedEvents = [];
      const store = createConversationStore(path.join(dir, "sessions"), clock);
      const mgr = createSessionManager({
        clock,
        store,
        limiter: () => gw,
        port: () => ({
          async turn(req) {
            recordedRequests.push({
              system: req.system,
              messages: req.messages.map((m) => ({ role: m.role, text: m.text })),
            });
            return {
              text: "已按技能规范完成。",
              stopReason: "stop",
              toolCalls: [],
              usage: { input: 100, cachedInput: 0, output: 12 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => makeSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: (ev) => emittedEvents.push(ev),
      });

      // 首轮普通消息冻结 Tier 0+1
      const c1 = await mgr.send(TARGET, { text: "先打个招呼" });
      await mgr.idle(TARGET);
      // 第二轮显式触发 /write（对应 write-chapter 槽位）
      await mgr.send(TARGET, {
        conversationId: c1.conversationId,
        text: "写第3章",
        skillCommand: "write",
      });
      await mgr.idle(TARGET);

      assert.equal(recordedRequests.length, 2);
      assert.equal(
        recordedRequests[0].system,
        recordedRequests[1].system,
        "Tier 0/1 System Prompt 必须逐字节恒定",
      );
      const secondUserText =
        recordedRequests[1].messages[recordedRequests[1].messages.length - 1].text;
      assert.match(secondUserText, /<injected_skill id="write-chapter" command="write"/);
      assert.match(secondUserText, /<\/injected_skill>/);
      assert.equal(stripInjectedSkillTags(secondUserText), "写第3章");

      assert.ok(
        emittedEvents.some(
          (e) =>
            e.kind === "session" &&
            e.event.type === "skill_loaded" &&
            e.event.skillId === "write-chapter",
        ),
      );
      const view = await mgr.view(TARGET, { conversationId: c1.conversationId });
      assert.ok(view.loadedSkills?.includes("write-chapter"));
      const userMsg = view.messages.filter((m) => m.role === "user")[1];
      assert.equal(userMsg?.text, "写第3章", "UI 投影应剥离 <injected_skill> 正文块");
      await mgr.dispose();
    });
  });

  it("3b: 子代理省略 skillIds 时按 defaultSubagent 自动挂载技能（D-010），显式传入 skillIds 则仅加载指定技能", async () => {
    const deskMod = await desktop();
    const { createConversationStore, createSessionManager, saveUserSkill } = deskMod;
    const { createUniversalTools } = deskMod;

    // 1. skillIds 省略：自动挂载 drafter 默认技能（且 user fork 优先覆盖 builtin 槽位）；显式传 skillIds：仅挂指定技能
    await withTempDir("zz-subagent-auto-skill-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 4, 9, 0, 0));
      const gw = await makeGateway();
      const userDir = path.join(dir, "user-skills");
      await saveUserSkill(
        userDir,
        "fanqie",
        "my-drafter-fork",
        [
          "---",
          "id: my-drafter-fork",
          "name: 用户起稿覆盖",
          "command: write",
          "description: 用户覆盖起稿技能",
          "mode: fanqie",
          "defaultSubagent: drafter",
          "---",
          "",
          "# 用户定制起稿规范",
          "MARKER_USER_DRAFTER_OVERRIDE",
        ].join("\n"),
      );

      const capturedSystems = [];
      let leadRound = 0;
      const mgr = createSessionManager({
        clock,
        store: createConversationStore(path.join(dir, "sessions"), clock),
        limiter: () => gw,
        port: () => ({
          async turn(req) {
            if (req.system.includes("番茄起稿专家")) {
              capturedSystems.push(req.system);
              return {
                text: "子代理完成。",
                stopReason: "stop",
                toolCalls: [],
                usage: { input: 20, cachedInput: 0, output: 8 },
                cost: 0,
              };
            }
            leadRound += 1;
            if (leadRound === 1) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "sub-auto",
                    name: "subagent_run",
                    args: { kind: "drafter", task: "写第1章" },
                  },
                ],
                usage: { input: 20, cachedInput: 0, output: 8 },
                cost: 0,
              };
            }
            if (leadRound === 2) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "sub-explicit",
                    name: "subagent_run",
                    args: { kind: "drafter", task: "只看纲要", skillIds: ["plan-outline"] },
                  },
                ],
                usage: { input: 20, cachedInput: 0, output: 8 },
                cost: 0,
              };
            }
            if (leadRound === 3) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "sub-opt-out",
                    name: "subagent_run",
                    args: { kind: "drafter", task: "纯空白不挂技能", skillIds: [] },
                  },
                ],
                usage: { input: 20, cachedInput: 0, output: 8 },
                cost: 0,
              };
            }
            return {
              text: "两次委派完成。",
              toolCalls: [],
              usage: { input: 20, cachedInput: 0, output: 8 },
              cost: 0,
            };
          },
        }),
        bindingForTier: () => ({
          connection: "c1",
          model: "m1",
          contextWindow: 128_000,
          maxTokens: 4096,
        }),
        modeSpec: () => ({
          ...makeSimpleModeSpec([]),
          tools: () => createUniversalTools({ mode: "fanqie" }),
        }),
        skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills"), userDir }),
        toolCtx: () => ({
          workspaceRoot: dir,
          readonly: false,
          host: {
            navigate: () => {},
            stageArtifact: () => {},
            suggestPatch: () => {},
            spawnSubagent: async () => {
              throw new Error("unused");
            },
            notifyWorkspaceChanged: () => {},
          },
        }),
        context: () => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
        emit: () => {},
      });

      await mgr.send(TARGET, { text: "测试子代理自动挂技能" });
      await mgr.idle(TARGET);
      assert.equal(capturedSystems.length, 3);
      assert.ok(
        capturedSystems[0].includes("MARKER_USER_DRAFTER_OVERRIDE"),
        "省略 skillIds 时应自动挂载 defaultSubagent=drafter 的用户覆盖技能",
      );
      assert.equal(
        capturedSystems[1].includes("MARKER_USER_DRAFTER_OVERRIDE"),
        false,
        "显式传入 skillIds 时不应再自动叠加未请求的 defaultSubagent 技能",
      );
      assert.ok(capturedSystems[1].includes("(plan-outline)"));
      assert.equal(
        capturedSystems[2].includes("已加载技能"),
        false,
        "显式传入 skillIds: [] 时不应自动挂载任何默认技能",
      );
      await mgr.dispose();
    });
  });

  it("3c: 压缩后按最近使用优先补回最多 3 项且 ≤12000 字符的技能，并跳过保留尾部已存在的技能", async () => {
    const deskMod = await desktop();
    const {
      createConversationStore,
      appendMessage,
      compactConversation,
      activeMessages,
      toChatMessages,
      saveUserSkill,
    } = deskMod;

    await withTempDir("zz-compact-reinject-", async (dir) => {
      const clock = createFakeClock(Date.UTC(2026, 6, 5, 9, 0, 0));
      const userDir = path.join(dir, "user-skills");
      const builtinDir = path.join(ROOT, "packages/fanqie/skills");
      const hugeBody = "正文规则段。".repeat(900);
      for (const id of ["sk-1", "sk-2", "sk-3", "sk-4", "sk-kept"]) {
        await saveUserSkill(
          userDir,
          "fanqie",
          id,
          `---\nid: ${id}\nname: 技能-${id}\ncommand: ${id}\nmode: fanqie\n---\n\n${hugeBody}`,
        );
      }
      const roots = { builtinDir, userDir };
      const store = createConversationStore(path.join(dir, "sessions"), clock);
      const conv = await store.create(TARGET);
      conv.frozenAnchor = "锚点";
      conv.loadedSkills = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-kept"];

      appendMessage(conv, {
        id: "u1",
        role: "user",
        text:
          '<injected_skill id="sk-1" command="sk-1" name="技能-1">body</injected_skill>\n\n第1轮：' +
          "字".repeat(4500),
        at: 1,
      });
      appendMessage(conv, {
        id: "a1",
        role: "assistant",
        text: "第1轮回复" + "字".repeat(4500),
        toolCalls: [],
        at: 2,
      });
      appendMessage(conv, {
        id: "u2",
        role: "user",
        text: '<injected_skill id="sk-kept" command="sk-kept" name="保留技能">kept</injected_skill>\n\n最新一轮问题',
        at: 3,
      });
      appendMessage(conv, { id: "a2", role: "assistant", text: "最新回答", toolCalls: [], at: 4 });
      await store.save(conv);

      const gw = await makeGateway(clock);
      await compactConversation(
        {
          clock,
          store,
          limiter: () => gw,
          port: () => ({
            async turn() {
              return {
                text: JSON.stringify({
                  activeTask: "推进写作",
                  scopeSummary: "第1章",
                  lockedDecisions: [],
                  continuityFacts: [],
                  openNextSteps: ["续写"],
                }),
                stopReason: "stop",
                toolCalls: [],
                usage: { input: 50, cachedInput: 0, output: 20 },
                cost: 0,
              };
            },
          }),
          binding: () => ({
            connection: "c1",
            model: "m1",
            contextWindow: 128_000,
            maxTokens: 2048,
          }),
          context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 120 }),
          modeSpec: () => makeSimpleModeSpec([]),
          skillRoots: () => roots,
          nextId: (p) => `${p}-${clock.now()}`,
          emit: () => {},
        },
        conv,
        "scope",
        "sys",
        { force: true },
      );

      const active = activeMessages(conv);
      const summary = active.find((m) => m.role === "summary");
      assert.ok(summary);
      const blockMatch = /<reinjected_skills>[\s\S]*?<\/reinjected_skills>/.exec(summary.text);
      assert.ok(blockMatch, "压缩摘要消息中应附加 <reinjected_skills> 保活区块");
      assert.ok(blockMatch[0].length <= 12_000, "再注入块总字符数不得超过 12000");
      assert.equal(
        blockMatch[0].includes("(sk-kept)"),
        false,
        "keptSuffix 中已有的技能不应重复注入",
      );
      assert.equal(blockMatch[0].includes("(sk-1)"), false, "最旧的技能应在超出 3 项上限时被淘汰");
      assert.ok(blockMatch[0].includes("(sk-4)"), "最近的技能应优先保留");

      // UI 投影剥离 <reinjected_skills> 与 <injected_skill>
      const uiMsgs = toChatMessages(active);
      assert.equal(
        uiMsgs.some(
          (m) => m.text.includes("<reinjected_skills>") || m.text.includes("<injected_skill"),
        ),
        false,
      );
    });
  });
});
