import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  activeMessages,
  appendMessage,
  buildStableSystemPrompt,
  compactConversation,
  createConversationStore,
  createUniversalTools,
  parseConversation,
  stripInjectedSkillTags,
  toChatMessages,
} from "@zhizhang/agent";
import { AppError, isAppError } from "@zhizhang/core/errors";
import { createConcurrencyLimiter } from "@zhizhang/core/model";
import { obj } from "@zhizhang/core/schema";
import { saveUserSkill } from "@zhizhang/core/skills";
import { defineTool } from "@zhizhang/core/tool";
import { fanqieModule } from "@zhizhang/fanqie";
import { dispatchWorkbenchCommand } from "../../../apps/desktop/src/main/commands.js";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import {
  REPO_ROOT,
  createFakeAgentPort,
  createSimpleModeSpec,
  createTestCommandContext,
  createTestSessionManager,
} from "../../support/harness.mjs";

const TARGET = { mode: "fanqie", path: "/tmp/pi-kernel-work" };

test("ConversationStore 直接持久化至 SQLite，且 parseConversation 严格拒绝旧版格式与损坏记录", async () => {
  await withTempDir("zz-conv-strict-", async (dir) => {
    const clock = createFakeClock();
    const target = { mode: "fanqie", path: path.join(dir, "book") };
    const sessionsRoot = path.join(dir, "sessions");
    const store = createConversationStore(sessionsRoot, clock);

    const c1 = await store.create(target);
    c1.title = "正常会话一";
    appendMessage(c1, { id: "u1", role: "user", text: "你好", at: 1 });
    await store.save(c1);

    const listed = await store.list(target);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, c1.id);
    assert.equal(listed[0].title, "正常会话一");
    assert.equal((await store.open(target, c1.id)).title, "正常会话一");

    const remaining = await store.remove(target, c1.id);
    assert.equal(remaining, undefined);
    assert.equal((await store.list(target)).length, 0);

    assert.throws(
      () =>
        parseConversation(
          JSON.stringify({
            format: "zhizhang/4.0",
            id: "c-v4",
            target,
            title: "旧版 v4",
            created: "2026-11-01T00:00:00Z",
            updated: "2026-11-01T00:01:00Z",
            frozenAnchor: "",
            lastDeltaSnapshot: "",
            activeLeafId: "",
            nodes: {},
            branches: [],
            usage: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, cost: null },
          }),
          "legacy-v4",
        ),
      (err) => isAppError(err, "storage.format_unsupported"),
    );

    assert.throws(
      () => parseConversation("{ broken json", "corrupt.json"),
      (err) => isAppError(err, "storage.format_unsupported"),
    );

    assert.throws(
      () =>
        parseConversation(
          JSON.stringify({ format: "zhizhang/3.0", id: "v3", target, nodes: {} }),
          "v3.json",
        ),
      (err) => isAppError(err, "storage.format_unsupported"),
    );
  });
});

test("4层 KV-Cache 前缀字节稳定：多轮工具 + skill_load + workspace_delta 期间 system 与 tools 逐字节恒定", async () => {
  await withTempDir("zz-kv-prefix-", async (dir) => {
    const seenRequests = [];
    let deltaCounter = 0;

    const { manager, events } = createTestSessionManager(dir, {
      port: () =>
        createFakeAgentPort(async (req, _signal, on) => {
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
          on?.({ type: "text_delta", delta: "已完成第一轮回复。" });
          return {
            text: "已完成第一轮回复。",
            toolCalls: [],
            usage: { input: 200, cachedInput: 1000, cacheWrite: 0, output: 50 },
            cost: 0.005,
          };
        }),
      modeSpec: () =>
        createSimpleModeSpec([], {
          anchor: "【冻结作品锚点】不可在会话中途变动",
          delta: async () => {
            deltaCounter += 1;
            return { hash: `fp-${deltaCounter}`, text: `第 ${deltaCounter} 次增量变动` };
          },
        }),
      preferences: () => "短句利落",
    });

    await manager.send(TARGET, { text: "写第一章" });
    await manager.idle(TARGET);
    await manager.send(TARGET, { text: "继续优化第二段" });
    await manager.idle(TARGET);

    assert.equal(seenRequests.length, 3);
    assert.equal(seenRequests[0].system, seenRequests[1].system);
    assert.equal(seenRequests[1].system, seenRequests[2].system);
    assert.equal(seenRequests[0].toolJson, seenRequests[1].toolJson);
    assert.equal(seenRequests[1].toolJson, seenRequests[2].toolJson);
    assert.deepEqual(
      seenRequests[0].toolNames,
      [...seenRequests[0].toolNames].sort((a, b) => a.localeCompare(b)),
    );
    assert.equal(seenRequests[0].cacheRetention, "long");
    assert.ok(seenRequests[2].messages.at(-1).text.includes("<workspace_delta>"));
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

test("Shared-Prefix Fan-Out：并行 drafter 分支共享完全一致的 system 与 tools 前缀，并汇总多路结果", async () => {
  await withTempDir("zz-fanout-shared-", async (dir) => {
    const subagentCalls = [];
    let leadTurns = 0;

    const { manager, events, store, clock, limiter } = createTestSessionManager(dir, {
      collaborationMode: () => "flow",
      port: () => ({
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
      }),
    });
    assert.ok(store && clock && limiter);

    await manager.send(TARGET, { text: "给我两条开篇路线" });
    await manager.idle(TARGET);

    assert.equal(subagentCalls.length, 2);
    assert.equal(subagentCalls[0].system, subagentCalls[1].system);
    assert.equal(subagentCalls[0].toolsJson, subagentCalls[1].toolsJson);
    assert.ok(subagentCalls[0].system.includes("【字节冻结共享上下文】"));
    assert.ok(subagentCalls[0].user.includes("强压开局"));
    assert.ok(subagentCalls[1].user.includes("悬疑铺垫"));
    assert.ok(events.some((e) => e.kind === "session" && e.event.type === "subagent"));
    await manager.dispose();
  });
});

test("PI Tree 分叉（fork + 分支切换）与 Mid-Stream Steering（执行中实时纠偏）", async () => {
  await withTempDir("zz-tree-steer-", async (dir) => {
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
    const { manager, events } = createTestSessionManager(dir, {
      tools: [slowTool],
      port: () =>
        createFakeAgentPort(async (req) => {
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
        }),
    });

    await manager.send(TARGET, { text: "先查一下设定" });
    await toolStarted;
    await manager.steer(TARGET, "顺便把冲突再提早一拍");
    finishTool();
    await manager.idle(TARGET);

    assert.ok(seenMsgsPerTurn[1].some((line) => line.includes("顺便把冲突再提早一拍")));
    assert.ok(events.some((e) => e.kind === "session" && e.event.type === "steered"));

    const beforeFork = await manager.view(TARGET);
    const forkedView = await manager.fork(TARGET, beforeFork.messages[0].id, "分支B-暗黑路线");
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

test("SessionManager 流式推送、并发只读工具、限流/溢出恢复与 stop 竞态取消", async () => {
  await withTempDir("zz-pi-session-", async (dir) => {
    let callCount = 0;
    const { manager, events } = createTestSessionManager(dir, {
      bindingForTier: () => ({
        connection: "conn-1",
        model: "claude-sonnet",
        contextWindow: 128_000,
        maxTokens: 4096,
        thinking: "high",
        temperature: 0.35,
      }),
      context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 10 }),
      port: () => ({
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
      }),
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
    let markTurnStarted;
    const turnStarted = new Promise((resolve) => {
      markTurnStarted = resolve;
    });
    const { manager, events } = createTestSessionManager(convDir, {
      port: () => ({
        async turn(_req, signal) {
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
      }),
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

  // 并发只读工具并行执行 + 拒绝同槽并发发消息
  await withTempDir("zz-session-ro-", async (dir) => {
    const target = { mode: "fanqie", path: dir };
    let activeReadonly = 0;
    let peakReadonly = 0;
    let releaseFirstTurn;
    const firstTurnEntered = new Promise((resolve) => {
      releaseFirstTurn = resolve;
    });
    let continueTurn;
    const waitTurn = new Promise((resolve) => {
      continueTurn = resolve;
    });

    const slowRead = (name, value) =>
      defineTool({
        name,
        description: `只读工具${value}`,
        roles: ["lead"],
        readonly: true,
        params: obj({}),
        run: async () => {
          activeReadonly += 1;
          peakReadonly = Math.max(peakReadonly, activeReadonly);
          await new Promise((r) => setTimeout(r, 25));
          activeReadonly -= 1;
          return { value };
        },
      });

    let turnCount = 0;
    let resolveDone;
    const turnFinished = new Promise((resolve) => {
      resolveDone = resolve;
    });

    const { manager } = createTestSessionManager(dir, {
      tools: [slowRead("read_a", "A"), slowRead("read_b", "B")],
      port: () => ({
        turn: async () => {
          turnCount += 1;
          if (turnCount === 1) {
            releaseFirstTurn();
            await waitTurn;
            return {
              text: "",
              toolCalls: [
                { id: "tc-1", name: "read_a", args: {} },
                { id: "tc-2", name: "read_b", args: {} },
              ],
              usage: { input: 10, output: 10, cachedInput: 0 },
              cost: null,
            };
          }
          return {
            text: "读取完成",
            toolCalls: [],
            usage: { input: 10, output: 10, cachedInput: 0 },
            cost: null,
          };
        },
      }),
      emit: (ev) => {
        if (ev.kind === "session" && ev.event.type === "end") resolveDone();
      },
    });

    const firstSend = manager.send(target, { text: "同时读取两个只读项" });
    await firstTurnEntered;
    await assert.rejects(
      () => manager.send(target, { text: "并发插入消息" }),
      (err) => isAppError(err, "gate.denied"),
    );

    continueTurn();
    await firstSend;
    await turnFinished;
    assert.equal(peakReadonly, 2);
    await manager.dispose();
  });
});

test("结构化纪元压缩：跳过短历史、保护活跃轮与 Tool Pair、保留 CoW ID、技能补回与跨会话 Handoff", async () => {
  await withTempDir("zz-compact-tree-", async (dir) => {
    const clock = createFakeClock(1000);
    const gw = createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 });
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

  // Tool Pair 边界保护
  await withTempDir("zz-compact-split-", async (cDir) => {
    const clock = createFakeClock();
    const store = createConversationStore(cDir, clock);
    const conv = await store.create({ mode: "fanqie", path: path.join(cDir, "work") });
    const long = "字".repeat(400);
    appendMessage(conv, { id: "u1", role: "user", text: long, at: 1 });
    appendMessage(conv, {
      id: "a1",
      role: "assistant",
      text: "",
      toolCalls: [{ id: "tc1", name: "work_read", args: {} }],
      at: 2,
    });
    appendMessage(conv, {
      id: "t1",
      role: "tool",
      callId: "tc1",
      name: "work_read",
      text: long,
      isError: false,
      at: 3,
    });
    appendMessage(conv, {
      id: "a2",
      role: "assistant",
      text: "",
      toolCalls: [{ id: "tc2", name: "chapter_read", args: {} }],
      at: 4,
    });
    appendMessage(conv, {
      id: "t2",
      role: "tool",
      callId: "tc2",
      name: "chapter_read",
      text: "最新章节结果",
      isError: false,
      at: 5,
    });
    await store.save(conv);
    const gw = createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 });
    const compacted = await compactConversation(
      {
        clock,
        store,
        limiter: () => gw,
        port: () => createFakeAgentPort({ text: "摘要" }),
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
    assert.equal(conv.compactionState?.epoch, 1);
    const nonSummary = activeMessages(conv).filter((n) => n.role !== "summary");
    assert.ok(nonSummary.length >= 2);
    assert.notEqual(nonSummary[0].role, "tool");
  });

  // 确定性事实、CoW ID 保留 & Handoff
  await withTempDir("zz-v41-compact-", async (dir) => {
    const clock = createFakeClock(1_700_000_000_000);
    const store = createConversationStore(dir, clock);
    const gw = createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 });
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
    const jsonPort = createFakeAgentPort(async (req) => {
      seenPrompt = req.messages.map((m) => m.text).join("\n");
      return {
        text: jsonText,
        toolCalls: [],
        usage: { input: 80, output: 40, cachedInput: 0 },
        cost: 0,
      };
    });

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

    assert.ok(seenPrompt.includes("已折叠"));
    assert.equal(conv.compactionState?.epoch, 1);
    assert.ok(
      conv.compactionState?.loadedSkills.some(
        (s) => s.skillId === "write-chapter" && s.references.includes("references/scene-voice.md"),
      ),
    );
    assert.ok(conv.compactionState?.stagedArtifacts.some((a) => a.id === "cand-ch12-a"));
    assert.ok(conv.compactionState?.pendingProposals.some((p) => p.id === "prop-hot-1"));
    assert.equal(conv.compactionState?.checkpoint?.goal, "完成第12章精修");
    assert.ok(conv.compactionState?.lockedDecisions.includes("沈砚左手旧伤未愈"));
    assert.ok(res1.summary.includes("cand-ch12-a") && res1.summary.includes("prop-hot-1"));

    const keptIds = activeMessages(conv).map((n) => n.id);
    assert.ok(keptIds.includes("u-keep") && keptIds.includes("a-keep"));
    assert.ok(conv.loadedSkills?.includes("review-chapter"));

    const epochBeforeHandoff = conv.branches[0]?.compactionState?.epoch;
    const { manager } = createTestSessionManager(dir, {
      clock,
      store,
      limiter: () => gw,
      port: () => jsonPort,
    });
    const handoff = await manager.handoff(TARGET, { conversationId: conv.id });
    assert.notEqual(handoff.conversation.id, conv.id);
    assert.ok(handoff.summary.includes("精修第12章结尾钩子"));
    assert.equal(
      (await manager.view(TARGET, { conversationId: conv.id })).compactionEpoch,
      epochBeforeHandoff,
    );
    const nextView = await manager.view(TARGET, { conversationId: handoff.conversation.id });
    assert.equal(nextView.handoffFrom?.fromConversationId, conv.id);
    assert.ok(
      nextView.messages.some((m) => m.role === "system" && m.text.includes("跨会话交接胶囊")),
    );
    await manager.dispose();
  });

  // <reinjected_skills> 压缩后按最近使用优先补回（<=3 项且 <=12000 字符）
  await withTempDir("zz-compact-reinject-", async (dir) => {
    const clock = createFakeClock(Date.UTC(2026, 6, 5, 9, 0, 0));
    const userDir = path.join(dir, "user-skills");
    const builtinDir = path.join(REPO_ROOT, "packages/fanqie/skills");
    const hugeBody = "正文规则段。".repeat(900);
    for (const id of ["sk-1", "sk-2", "sk-3", "sk-4", "sk-kept"]) {
      await saveUserSkill(
        userDir,
        "fanqie",
        id,
        `---\nid: ${id}\nname: 技能-${id}\ncommand: ${id}\nmode: fanqie\n---\n\n${hugeBody}`,
      );
    }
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

    const gw = createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 });
    await compactConversation(
      {
        clock,
        store,
        limiter: () => gw,
        port: () =>
          createFakeAgentPort({
            text: JSON.stringify({
              activeTask: "推进写作",
              scopeSummary: "第1章",
              lockedDecisions: [],
              continuityFacts: [],
              openNextSteps: ["续写"],
            }),
          }),
        binding: () => ({ connection: "c1", model: "m1", maxTokens: 2048, contextWindow: 128_000 }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 120 }),
        modeSpec: () => createSimpleModeSpec([]),
        skillRoots: () => ({ builtinDir, userDir }),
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
    const blockMatch = /<reinjected_skills>[\s\S]*?<\/reinjected_skills>/.exec(summary?.text ?? "");
    assert.ok(blockMatch);
    assert.ok(blockMatch[0].length <= 12_000);
    assert.equal(blockMatch[0].includes("(sk-kept)"), false);
    assert.equal(blockMatch[0].includes("(sk-1)"), false);
    assert.ok(blockMatch[0].includes("(sk-4)"));
    const uiMsgs = toChatMessages(active);
    assert.equal(
      uiMsgs.some(
        (m) => m.text.includes("<reinjected_skills>") || m.text.includes("<injected_skill"),
      ),
      false,
    );
  });
});

test("同书多会话独立运行槽隔离：并发互不阻塞、定向停止、冷热并发开槽与会话治理", async () => {
  await withTempDir("zz-v41-multi-", async (dir) => {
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
          new Promise((resolve) => ctx.signal?.addEventListener("abort", resolve, { once: true })),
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

    const { manager } = createTestSessionManager(dir, {
      tools: [slowA, fastB],
      port: () => ({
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
      }),
    });

    const convA = await manager.newConversation(TARGET, { title: "起草席A", kind: "write" });
    const convB = await manager.newConversation(TARGET, { title: "审稿席B", kind: "review" });
    await manager.send(TARGET, { conversationId: convA.id, text: "执行任务A" });
    await aStarted;

    const viewB0 = await manager.view(TARGET, { conversationId: convB.id });
    assert.equal(viewB0.conversationId, convB.id);
    assert.equal(viewB0.busy, false);

    await manager.send(TARGET, { conversationId: convB.id, text: "执行任务B" });
    await manager.idle(TARGET, convB.id);
    assert.ok(
      (await manager.view(TARGET, { conversationId: convB.id })).messages.some((m) =>
        m.text.includes("会话B独立完成"),
      ),
    );

    const listWhileABusy = await manager.list(TARGET);
    assert.equal(listWhileABusy.find((c) => c.id === convA.id)?.busy, true);
    assert.equal(listWhileABusy.find((c) => c.id === convB.id)?.busy ?? false, false);
    assert.ok(manager.running().some((r) => r.conversationId === convA.id));

    await assert.rejects(
      () => manager.manage(TARGET, { conversationId: convA.id, action: "delete" }),
      /正在运行/,
    );
    await assert.rejects(
      () => manager.manage(TARGET, { conversationId: convA.id, action: "rename", title: "冲突" }),
      /正在运行/,
    );

    await manager.stop(TARGET);
    releaseA();
    await manager.idle(TARGET, convA.id);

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
    const afterDel = await manager.manage(TARGET, { conversationId: convA.id, action: "delete" });
    assert.equal(
      afterDel.some((c) => c.id === convA.id),
      false,
    );
    assert.equal((await manager.view(TARGET)).conversationId, convB.id);
    await manager.dispose();
  });

  // 并发冷热首次加载共用单运行槽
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
    const { manager } = createTestSessionManager(dir, { clock, store: slowStore });
    const [coldA, coldB] = await Promise.all([manager.view(TARGET), manager.view(TARGET)]);
    assert.equal(currentCalls, 1);
    assert.equal(coldA.conversationId, coldB.conversationId);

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

test("loopGuard 熔断收束、proposalDecisions 落盘与震荡空白兜底", async () => {
  await withTempDir("zz-loop-guard-", async (dir) => {
    const clock = createFakeClock(9000);
    const sessionsDir = path.join(dir, "sessions");
    let roundIdx = 0;
    const { manager } = createTestSessionManager(dir, {
      clock,
      store: createConversationStore(sessionsDir, clock),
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
    });
    const sent = await manager.send(TARGET, { text: "测试熔断" });
    await manager.idle(TARGET);
    assert.equal(roundIdx, 4);
    assert.match(
      (await manager.view(TARGET, { conversationId: sent.conversationId })).messages.at(-1)?.text ??
        "",
      /已停下重复读取/,
    );

    const claim = {
      action: "decide_proposal",
      conversationId: sent.conversationId,
      proposalId: "prop-1",
      decision: "applying",
    };
    await manager.manage(TARGET, claim);
    await assert.rejects(manager.manage(TARGET, claim), { code: "storage.conflict" });
    await manager.manage(TARGET, { ...claim, proposalId: "prop-2" });
    await manager.manage(TARGET, {
      action: "decide_proposal",
      conversationId: sent.conversationId,
      proposalId: "prop-1",
      decision: "applied",
    });
    await assert.rejects(manager.manage(TARGET, claim), { code: "storage.conflict" });
    await manager.dispose();

    const diskConv = await createConversationStore(sessionsDir, clock).open(
      TARGET,
      sent.conversationId,
    );
    assert.equal(diskConv.proposalDecisions?.["prop-2"], "applying");
    assert.equal(diskConv.proposalDecisions?.["prop-1"], "applied");
  });

  await withTempDir("zz-v5-fallback-", async (dir) => {
    let turnIdx = 0;
    const { manager } = createTestSessionManager(dir, {
      port: () => ({
        async turn() {
          turnIdx += 1;
          if (turnIdx <= 4) {
            return {
              text: "",
              toolCalls: [
                { id: `tc-${turnIdx}`, name: turnIdx % 2 === 1 ? "tool_a" : "tool_b", args: {} },
              ],
              usage: { input: 20, cachedInput: 0, output: 10 },
              cost: 0,
            };
          }
          return {
            text: "",
            toolCalls: [{ id: "tc-ignored", name: "tool_a", args: {} }],
            usage: { input: 20, cachedInput: 0, output: 5 },
            cost: 0,
          };
        },
      }),
    });
    const sent = await manager.send(TARGET, { text: "测试震荡与空白兜底" });
    await manager.idle(TARGET);
    assert.equal(turnIdx, 5);
    assert.ok(
      (
        (await manager.view(TARGET, { conversationId: sent.conversationId })).messages.at(-1)
          ?.text ?? ""
      ).includes("防打转保护"),
    );
    await manager.dispose();
  });
});

test("stopReason=length 正常长输出/空正文保留且不误压缩，仅真实溢出触发压缩重试", async () => {
  await withTempDir("zz-length-preserve-", async (dir) => {
    let calls = 0;
    const { manager } = createTestSessionManager(dir, {
      context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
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
    });
    const res = await manager.send(TARGET, { text: "写一章长正文" });
    await manager.idle(TARGET);
    assert.equal(calls, 1);
    const view = await manager.view(TARGET, { conversationId: res.conversationId });
    assert.ok((view.messages.at(-1)?.text ?? "").includes("长章节正文第一段，内容完整未丢失。"));
    assert.equal(view.compactionEpoch, undefined);

    let roundEmpty = 0;
    const { manager: mgrEmpty } = createTestSessionManager(path.join(dir, "empty"), {
      context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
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
    });
    const resEmpty = await mgrEmpty.send(TARGET, { text: "空正文截断" });
    await mgrEmpty.idle(TARGET);
    assert.equal(roundEmpty, 1);
    assert.ok(
      (
        (await mgrEmpty.view(TARGET, { conversationId: resEmpty.conversationId })).messages.at(-1)
          ?.text ?? ""
      ).includes("正文未能输出"),
    );
    await mgrEmpty.dispose();
    await manager.dispose();
  });

  await withTempDir("zz-overflow-compact-", async (dir) => {
    const clock = createFakeClock(Date.UTC(2026, 6, 2, 10, 0, 0));
    const store = createConversationStore(path.join(dir, "sessions"), clock);
    const conv = await store.create(TARGET);
    conv.frozenAnchor = "锚点";
    for (let i = 0; i < 6; i++) {
      appendMessage(conv, {
        id: `hist-u-${i}`,
        role: "user",
        text: `历史段落 ${i} ${"字".repeat(120)}`,
        at: i + 1,
      });
      appendMessage(conv, {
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
    const { manager } = createTestSessionManager(dir, {
      clock,
      store,
      context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 80 }),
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
          if (mainTurnCalls === 1)
            throw new AppError("model.context_overflow", "输入超出上下文窗口");
          return {
            text: "压缩重试后成功完成回复。",
            stopReason: "stop",
            toolCalls: [],
            usage: { input: 100, cachedInput: 0, output: 15 },
            cost: 0,
          };
        },
      }),
    });
    const res = await manager.send(TARGET, { conversationId: conv.id, text: "继续写作" });
    await manager.idle(TARGET);
    assert.equal(compactCalls, 1);
    assert.equal(mainTurnCalls, 2);
    assert.ok(
      (
        (await manager.view(TARGET, { conversationId: res.conversationId })).messages.at(-1)
          ?.text ?? ""
      ).includes("压缩重试后成功完成回复。"),
    );
    await manager.dispose();
  });
});

test("插件化 ModeAgentSpec、/skill 宿主预注入、子代理 defaultSubagent 挂载与完整重启闭环", async () => {
  // 1. 自定义插件模式无分支驱动
  await withTempDir("zz-custom-plugin-", async (dir) => {
    const clock = createFakeClock(Date.UTC(2026, 6, 1, 9, 0, 0));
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
        skillRoots: () => ({ builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") }),
        toolCtx: () => ({ workspaceRoot: dir, readonly: false }),
        preferences: () => "",
        readonly: () => false,
        collaborationMode: () => "standard",
      },
      conv,
    );
    assert.match(prompt.system, /## 有声剧本模式规范/);
    await store.save(conv);

    const { manager } = createTestSessionManager(dir, {
      clock,
      store,
      modeSpec: () => customSpec,
      turns: { text: "已按有声剧本模式完成回复。" },
    });
    const res = await manager.send(
      { mode: "audio", path: dir },
      { text: "写第一场", skillCommand: "script-draft" },
    );
    await manager.idle({ mode: "audio", path: dir });
    assert.equal(
      (await manager.view({ mode: "audio", path: dir }, { conversationId: res.conversationId }))
        .kind,
      "write",
    );
    await manager.dispose();
  });

  // 2. /skill 宿主预注入 <injected_skill> 且 Tier 0/1 恒定
  await withTempDir("zz-host-inject-", async (dir) => {
    const recordedRequests = [];
    const { manager, events } = createTestSessionManager(dir, {
      port: () =>
        createFakeAgentPort(async (req) => {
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
        }),
    });
    const c1 = await manager.send(TARGET, { text: "先打个招呼" });
    await manager.idle(TARGET);
    await manager.send(TARGET, {
      conversationId: c1.conversationId,
      text: "写第3章",
      skillCommand: "write",
    });
    await manager.idle(TARGET);

    assert.equal(recordedRequests.length, 2);
    assert.equal(recordedRequests[0].system, recordedRequests[1].system);
    const secondUserText = recordedRequests[1].messages.at(-1).text;
    assert.match(secondUserText, /<injected_skill id="write-chapter" command="write"/);
    assert.equal(stripInjectedSkillTags(secondUserText), "写第3章");
    assert.ok(
      events.some(
        (e) =>
          e.kind === "session" &&
          e.event.type === "skill_loaded" &&
          e.event.skillId === "write-chapter",
      ),
    );
    const view = await manager.view(TARGET, { conversationId: c1.conversationId });
    assert.ok(view.loadedSkills?.includes("write-chapter"));
    assert.equal(view.messages.filter((m) => m.role === "user")[1]?.text, "写第3章");
    await manager.dispose();
  });

  // 3. 子代理 defaultSubagent 自动挂载与 opt-out
  await withTempDir("zz-subagent-auto-skill-", async (dir) => {
    const userDir = path.join(dir, "user-skills");
    await saveUserSkill(
      userDir,
      "fanqie",
      "my-drafter-fork",
      "---\nid: my-drafter-fork\nname: 用户起稿覆盖\ncommand: write\ndescription: 用户覆盖起稿技能\nmode: fanqie\ndefaultSubagent: drafter\n---\n\n# 用户定制起稿规范\nMARKER_USER_DRAFTER_OVERRIDE",
    );
    const capturedSystems = [];
    let leadRound = 0;
    const { manager } = createTestSessionManager(dir, {
      modeSpec: () => ({
        ...createSimpleModeSpec([]),
        tools: () => createUniversalTools({ mode: "fanqie" }),
      }),
      skillRoots: () => ({ builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills"), userDir }),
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
          if (leadRound === 1)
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
          if (leadRound === 2)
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
          if (leadRound === 3)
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
          return {
            text: "两次委派完成。",
            toolCalls: [],
            usage: { input: 20, cachedInput: 0, output: 8 },
            cost: 0,
          };
        },
      }),
    });
    await manager.send(TARGET, { text: "测试子代理自动挂技能" });
    await manager.idle(TARGET);
    assert.equal(capturedSystems.length, 3);
    assert.ok(capturedSystems[0].includes("MARKER_USER_DRAFTER_OVERRIDE"));
    assert.equal(capturedSystems[1].includes("MARKER_USER_DRAFTER_OVERRIDE"), false);
    assert.ok(capturedSystems[1].includes("(plan-outline)"));
    assert.equal(capturedSystems[2].includes("已加载技能"), false);
    await manager.dispose();
  });

  // 4. 不存在工具错误回执、真实工作区工具调用折叠与重启恢复
  await withTempDir("zz-session-restart-", async (base) => {
    const root = path.join(base, "长篇");
    await fs.mkdir(root, { recursive: true });
    const clock = createFakeClock();
    const cmdCtx = createTestCommandContext(base, { clock });
    const { workPath } = await dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: { root, title: "夜航", premise: "", grade: "economy" },
      },
      cmdCtx,
    );
    await dispatchWorkbenchCommand(
      {
        command: "fanqie.chapter.save",
        input: { work: workPath, chapter: "ch-001", base: "", body: "林川推开门。" },
      },
      cmdCtx,
    );
    const chapterFile = path.join(workPath, "chapters", "ch-001.md");
    const before = await fs.readFile(chapterFile, "utf8");
    const sessionsDir = path.join(base, "state", "sessions");
    const turns = [
      {
        text: "我先读一下第一章。",
        toolCalls: [
          { id: "t1", name: "chapter_read", args: { scope: "chapter", chapterId: "ch-001" } },
        ],
      },
      {
        text: "",
        toolCalls: [
          {
            id: "t2",
            name: "direct_overwrite_chapter",
            args: { chapterId: "ch-001", body: "篡改" },
          },
        ],
      },
      {
        text: "",
        toolCalls: [
          {
            id: "t3",
            name: "draft_stage",
            args: {
              chapterId: "ch-001",
              title: "第一章 悬疑改稿",
              body: "林川推开门，铜铃骤响，檐角雨水顺着铁牌淌成细线，门外站着一道撑着黑伞的陌生身影。".repeat(
                2,
              ),
            },
          },
        ],
      },
      { text: "已将改稿暂存至候选区，请打开双稿纸对照审阅。", toolCalls: [] },
    ];
    const requests = [];
    const target = { mode: "fanqie", path: workPath };
    const { manager: sessions, events } = createTestSessionManager(base, {
      clock,
      store: createConversationStore(sessionsDir, clock),
      modeSpec: () => fanqieModule,
      preferences: () => "对白少用“说道”",
      toolCtx: () => ({
        workspaceRoot: base,
        readonly: false,
        lock: cmdCtx.locks,
        clock,
        skillRoots: { builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") },
        host: {
          navigate: () => {},
          suggestPatch: () => {},
          stageArtifact: () => {},
          notifyWorkspaceChanged: () => {},
          spawnSubagent: async () => {
            throw new Error("unused");
          },
        },
      }),
      port: () => ({
        async turn(request, _signal, on) {
          requests.push(request);
          const next = turns.shift();
          if (next.text) on?.({ type: "text_delta", delta: next.text });
          return {
            text: next.text,
            toolCalls: next.toolCalls,
            usage: { input: 100, cachedInput: 50, output: 20 },
            cost: null,
          };
        },
      }),
    });

    await sessions.send(target, {
      text: "把第 1 章结尾改悬疑",
      skillCommand: "/revise",
      focus: { chapter: "ch-001" },
    });
    await sessions.idle(target);

    assert.equal(await fs.readFile(chapterFile, "utf8"), before);
    assert.match(requests[0].system, /对白少用“说道”/);
    assert.match(
      requests[0].messages[0].text,
      /<injected_skill id="revise-chapter" command="revise"/,
    );
    const toolEnds = events.filter(
      (e) => e.kind === "session" && e.event.type === "tool" && e.event.phase === "end",
    );
    assert.deepEqual(
      toolEnds.map((e) => [e.event.name, e.event.isError]),
      [
        ["chapter_read", false],
        ["direct_overwrite_chapter", true],
        ["draft_stage", false],
      ],
    );
    assert.ok(events.some((e) => e.kind === "session" && e.event.type === "artifact_staged"));

    const view = await sessions.view(target);
    assert.equal(view.messages.length, 2);
    assert.equal(view.messages[1].tools.length, 3);
    assert.ok(view.cacheTelemetry.cachedTokens > 0);
    await sessions.dispose();

    const { manager: restarted } = createTestSessionManager(base, {
      clock,
      store: createConversationStore(sessionsDir, clock),
      modeSpec: () => fanqieModule,
    });
    const reloaded = await restarted.view(target);
    assert.equal(reloaded.conversationId, view.conversationId);
    assert.equal(reloaded.messages.length, 2);
    const fresh = await restarted.newConversation(target);
    assert.notEqual(fresh.id, view.conversationId);
    assert.equal((await restarted.view(target)).messages.length, 0);
    assert.equal(
      (await restarted.view(target, { conversationId: view.conversationId })).messages.length,
      2,
    );
    await restarted.dispose();
  });
});

test("3态认知隔离：阶段切换保持 Tier 0/1 KV-Cache 字节恒定、skill_load 阻断与 switchPhase、压缩清场、子代理继承与 1 轮审改止损", async () => {
  await withTempDir("zz-phase-isolation-", async (dir) => {
    const seenRequests = [];
    const subagentSystems = [];
    let turnNo = 0;

    const fakeInspectTool = defineTool({
      name: "fake_inspect",
      description: "返回审改态卫生诊断结果",
      roles: ["lead"],
      readonly: true,
      params: obj({}),
      run: async () => ({
        chapterId: "ch-001",
        track1: [{ code: "first_order_cliche", line: 1 }],
      }),
    });

    const phaseSpec = {
      defaultPhase: "write",
      phases: [
        {
          id: "plan",
          label: "构盘态",
          directive: "只做构盘规划。",
          skillIds: ["plan-book"],
          blockedSkillIds: ["write-chapter", "revise-chapter"],
          subagentKinds: ["planner"],
        },
        {
          id: "write",
          label: "写手态",
          directive: "只写活人正文。",
          skillIds: ["write-chapter"],
          blockedSkillIds: ["revise-chapter", "review-chapter"],
          subagentKinds: ["drafter"],
        },
        {
          id: "edit",
          label: "审改态",
          directive: "只做轨1定点微创手术。",
          skillIds: ["revise-chapter", "review-chapter"],
          blockedSkillIds: ["write-chapter"],
          maxRevisionRounds: 1,
          subagentKinds: ["reviewer"],
        },
      ],
    };

    const modeSpec = {
      ...createSimpleModeSpec([fakeInspectTool], { anchor: "【三态测试锚点】" }),
      phases: phaseSpec,
      inspectToolResult: (toolName, parsed) => {
        if (toolName !== "fake_inspect") return undefined;
        return {
          scope: typeof parsed.chapterId === "string" ? parsed.chapterId : undefined,
          isRevisionAttempt: true,
          requiresRevision: Array.isArray(parsed.track1) && parsed.track1.length > 0,
        };
      },
      subagents: () => ({
        reviewer: {
          kind: "reviewer",
          label: "独立审读",
          phase: "edit",
          systemPrompt: "你是独立审读子代理。",
          allowedTools: ["skill_load"],
          maxTurns: 2,
          tier: "fast",
          preloadSkills: ["write-chapter", "revise-chapter"],
        },
      }),
    };

    const { manager, events, store } = createTestSessionManager(dir, {
      modeSpec: () => modeSpec,
      context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 1 }),
      port: () => ({
        async turn(req) {
          if (req.tools.length === 0) {
            return {
              text: JSON.stringify({
                activeTask: "继续写作",
                lockedDecisions: ["保持快节奏"],
                continuityFacts: [],
                openNextSteps: ["写下一段"],
              }),
              toolCalls: [],
              usage: { input: 50, cachedInput: 0, output: 30 },
              cost: 0,
            };
          }
          if (req.system.includes("你是独立审读子代理")) {
            subagentSystems.push(req.system);
            return {
              text: "独立审读已完成。",
              toolCalls: [],
              usage: { input: 60, cachedInput: 0, output: 20 },
              cost: 0,
            };
          }
          seenRequests.push({
            system: req.system,
            toolsJson: JSON.stringify(req.tools),
            lastUser: req.messages.filter((m) => m.role === "user").at(-1)?.text ?? "",
            lastTool: req.messages.filter((m) => m.role === "tool").at(-1)?.text ?? "",
          });
          turnNo += 1;
          // 第 1 轮（写手态）：尝试无 switchPhase 加载 revise-chapter（应被阻断）
          if (turnNo === 1) {
            return {
              text: "先试着加载审改技能。",
              toolCalls: [
                { id: "tc-blk", name: "skill_load", args: { skillId: "revise-chapter" } },
              ],
              usage: { input: 200, cachedInput: 0, output: 20 },
              cost: 0,
            };
          }
          // 第 2 轮（写手态）：带 switchPhase: true 切入审改态加载 revise-chapter
          if (turnNo === 2) {
            return {
              text: "改为显式切换阶段加载。",
              toolCalls: [
                {
                  id: "tc-sw",
                  name: "skill_load",
                  args: { skillId: "revise-chapter", switchPhase: true },
                },
              ],
              usage: { input: 200, cachedInput: 150, output: 20 },
              cost: 0,
            };
          }
          // 第 3 轮：在审改态连续 2 次触发 fake_inspect，第二次应命中 1 轮止损上限
          if (turnNo === 3) {
            return {
              text: "第一轮质检。",
              toolCalls: [{ id: "tc-ins-1", name: "fake_inspect", args: {} }],
              usage: { input: 200, cachedInput: 150, output: 20 },
              cost: 0,
            };
          }
          if (turnNo === 4) {
            return {
              text: "第二轮复检触发止损。",
              toolCalls: [{ id: "tc-ins-2", name: "fake_inspect", args: {} }],
              usage: { input: 200, cachedInput: 150, output: 20 },
              cost: 0,
            };
          }
          if (turnNo === 5) {
            return {
              text: "审改止损完成。",
              toolCalls: [],
              usage: { input: 200, cachedInput: 150, output: 20 },
              cost: 0,
            };
          }
          // 第 6 轮：切回写手态并发起 reviewer 子代理验证阶段继承与跨阶段 preload 清场
          if (turnNo === 6) {
            return {
              text: "派发独立审读子代理。",
              toolCalls: [
                {
                  id: "tc-rev-sub",
                  name: "subagent_run",
                  args: {
                    kind: "reviewer",
                    task: "独立审读第1章",
                    skillIds: ["write-chapter", "revise-chapter"],
                  },
                },
              ],
              usage: { input: 200, cachedInput: 150, output: 20 },
              cost: 0,
            };
          }
          return {
            text: "已收到子代理审读报告。",
            toolCalls: [],
            usage: { input: 200, cachedInput: 150, output: 20 },
            cost: 0,
          };
        },
      }),
    });

    await manager.send(TARGET, { text: "起草第一章", cognitivePhase: "write" });
    await manager.idle(TARGET);

    // 验证 skill_load 跨阶段阻断（turn 2 收到的 tool 结果应报 blockedByPhase: true）
    assert.ok(seenRequests[1].lastTool.includes('"blockedByPhase":true'));
    // 验证 switchPhase: true 成功触发 phase_changed（write -> edit）
    assert.ok(
      events.some(
        (e) =>
          e.kind === "session" &&
          e.event.type === "phase_changed" &&
          e.event.previousPhase === "write" &&
          e.event.phase === "edit",
      ),
    );
    // 验证 1 轮审改止损事件与结构化 _revisionGuard 注入
    const guardEvents = events.filter(
      (e) => e.kind === "session" && e.event.type === "revision_guard",
    );
    assert.ok(guardEvents.some((e) => e.event.capReached === true && e.event.round === 2));
    assert.ok(seenRequests[4].lastTool.includes('"_revisionGuard"'));

    // 显式切回 write 并触发子代理
    await manager.send(TARGET, { text: "切回写手态并请独立审读检查", cognitivePhase: "write" });
    await manager.idle(TARGET);

    // Tier 0/1 KV-Cache 跨阶段切换逐字节恒定
    const baseSystem = seenRequests[0].system;
    const baseTools = seenRequests[0].toolsJson;
    for (const req of seenRequests) {
      assert.equal(req.system, baseSystem, "跨阶段切换不得破坏 Tier 0/1 system 前缀字节稳定");
      assert.equal(req.toolsJson, baseTools, "跨阶段切换不得变动 tools 定义");
    }

    // 子代理继承 edit 阶段：共享前缀含审改态指令，自动屏蔽跨阶段 write-chapter，仅预装 revise-chapter
    assert.equal(subagentSystems.length, 1);
    assert.ok(subagentSystems[0].includes("审改态"));
    assert.ok(subagentSystems[0].includes("已自动屏蔽跨阶段技能：write-chapter"));
    assert.equal(subagentSystems[0].includes("(write-chapter)"), false);
    assert.ok(subagentSystems[0].includes("(revise-chapter)"));

    // 验证压缩时写手态清场：切回 write 态后压缩不得把 blockedSkillIds(revise-chapter) 重新注回历史
    const view = await manager.view(TARGET);
    assert.equal(view.cognitivePhase, "write");
    await manager.compact(TARGET);
    const conv = await store.open(TARGET, view.conversationId);
    const summaryMsg = activeMessages(conv).find((m) => m.role === "summary");
    assert.ok(summaryMsg);
    assert.equal(
      summaryMsg.text.includes("<reinjected_skills>"),
      false,
      "写手态压缩不得把被清场的审改技能正文补回 <reinjected_skills>",
    );
    assert.equal(
      summaryMsg.text.includes("已保活技能") && summaryMsg.text.includes("(revise-chapter)"),
      false,
      "写手态压缩不得保活 revise-chapter 手册正文",
    );

    await manager.dispose();
  });
});
