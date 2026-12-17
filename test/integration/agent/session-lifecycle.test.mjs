import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import {
  activeMessages,
  appendMessage,
  createConversationStore,
  resolveBranchCompactionState,
} from "@zhizhang/agent";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import {
  createFakeAgentPort,
  createTestSessionManager,
  createSimpleModeSpec,
} from "../../support/harness.mjs";
import { runAgentLoop } from "../../../packages/agent/src/loop.js";
import { contextTokens } from "../../../packages/agent/src/projection.js";
import { requestOverhead } from "../../../packages/agent/src/round.js";
const answer = (text = "已完成") => ({
  text,
  toolCalls: [],
  usage: { input: 6, cachedInput: 1, output: 2 },
  cost: 0,
});
const summary = JSON.stringify({ activeTask: "续写合成文本", lockedDecisions: ["保留既有约束"] });
const fixture = (fn) =>
  withTempDir("zz-agent61-", async (dir) => {
    const target = { mode: "fanqie", path: path.join(dir, "合成作品") };
    const store = createConversationStore(dir, createFakeClock());
    await fn({ dir, target, store });
  });
const endReasons = (events) =>
  events.filter((e) => e.event.type === "end").map((e) => e.event.reason);
async function seed(store, target, long = true) {
  const conv = await store.create(target, { title: "测试" });
  const lines = [long ? "旧对话".repeat(1300) : "短", "确认", "最新作者问题", "最近回复"];
  lines.forEach((text, i) =>
    appendMessage(conv, {
      role: i % 2 ? "assistant" : "user",
      id: "m" + i,
      text,
      at: i + 1,
      ...(i % 2 ? { toolCalls: [] } : {}),
    }),
  );
  await store.save(conv);
  return conv.id;
}

test("冷开显式和隐式会话：stop/idle 绑定已登记请求，下一次发送不被误杀", async () =>
  fixture(async ({ dir, target, store }) => {
    const id = await seed(store, target);
    for (const [sendId, stopId] of [
      [undefined, undefined],
      [id, id],
      [undefined, id],
    ]) {
      let calls = 0;
      const { manager, events } = createTestSessionManager(dir, {
        store,
        port: () =>
          createFakeAgentPort(async () => {
            calls++;
            return answer();
          }),
      });
      const sending = manager.send(target, { text: "马上停止", conversationId: sendId });
      const idle = manager.idle(target, stopId);
      const stop = manager.stop(target, stopId);
      await Promise.all([sending, stop, idle]);
      assert.equal(calls, 0);
      assert.deepEqual(endReasons(events), ["cancelled"]);
      assert.equal(
        (await manager.view(target)).messages.some((m) => m.text.includes("马上停止")),
        false,
      );
      const next = manager.send(target, { text: "新的请求" });
      await manager.idle(target);
      await next;
      assert.equal(calls, 1);
      assert.deepEqual(endReasons(events), ["cancelled", "done"]);
      await manager.dispose();
    }
  }));

test("模型不响应中断时先结束宿主轮次，迟到的流、回答与纠偏不污染下一轮", async () =>
  fixture(async ({ dir, target, store }) => {
    const started = Promise.withResolvers(),
      late = Promise.withResolvers();
    let calls = 0;
    const { manager, events } = createTestSessionManager(dir, {
      store,
      port: () =>
        createFakeAgentPort(async (req, signal, on) => {
          if (++calls > 1) {
            assert.doesNotMatch(JSON.stringify(req), /迟到|未处理纠偏/);
            return answer();
          }
          started.resolve(signal);
          await late.promise;
          on({ type: "text_delta", delta: "迟到的片段" });
          return answer("迟到的回答");
        }),
    });
    const { conversationId: id } = await manager.send(target, { text: "第一次" });
    const signal = await started.promise;
    assert.equal((await manager.steer(target, "未处理纠偏", id)).queued, true);
    await manager.stop(target, id);
    assert.equal(signal.aborted, true);
    assert.deepEqual(manager.running(), []);
    late.resolve();
    await tick();
    assert.deepEqual(endReasons(events), ["cancelled"]);
    assert.deepEqual(
      events
        .map((e) => e.event.type)
        .filter((t) => ["message_end", "text_delta", "steered"].includes(t)),
      [],
    );
    assert.deepEqual(
      activeMessages(await store.open(target, id)).map((m) => m.role),
      ["user"],
    );
    await manager.send(target, { text: "继续", conversationId: id });
    await manager.idle(target, id);
    assert.deepEqual(endReasons(events), ["cancelled", "done"]);
    assert.equal(calls, 2);
    await manager.dispose();
  }));

test("runAgentLoop 直接入口：准备、回答与收束模型返回时取消，都不能消费后继结果", async () => {
  for (const at of ["before", "answer", "wrap"]) {
    const controller = new AbortController();
    const seen = [];
    await assert.rejects(
      runAgentLoop({
        signal: controller.signal,
        tools: [],
        toolCtx: {},
        maxRounds: at === "wrap" ? 0 : 1,
        async beforeRound() {
          if (at === "before") controller.abort();
        },
        async invokeRound() {
          seen.push("invoke");
          controller.abort();
          return answer();
        },
        onAnswer() {
          seen.push("consume");
        },
        appendWrapUpMessage() {
          seen.push("append");
        },
        async invokeWrapUpRound() {
          controller.abort();
          return answer();
        },
        onWrapUpAnswer() {
          seen.push("consume");
        },
      }),
      { name: "AbortError" },
    );
    assert.deepEqual(seen, at === "before" ? [] : [at === "answer" ? "invoke" : "append"]);
  }
});

for (const task of ["compact", "handoff", "automatic"]) {
  test(task + " 摘要可见可停止，停止或切换工作区不改分支、不创建交接空壳", async () =>
    fixture(async ({ dir, target, store }) => {
      const id = await seed(store, target);
      const entered = Promise.withResolvers(),
        late = Promise.withResolvers();
      const { manager, events } = createTestSessionManager(dir, {
        store,
        context: () => ({
          enabled: task === "automatic",
          budget: 1,
          keepRecentTokens: 12,
          triggerPercent: 70,
        }),
        port: () =>
          createFakeAgentPort(async (req, signal) => {
            assert.equal(req.tools.length, 0);
            entered.resolve(signal);
            await late.promise;
            return answer(summary);
          }),
      });
      const work =
        task === "compact"
          ? manager.compact(target, "", id)
          : task === "handoff"
            ? manager.handoff(target, { conversationId: id })
            : manager.send(target, { conversationId: id, text: "自动压缩" });
      const settled =
        task === "automatic"
          ? work
          : assert.rejects(work, (e) => e.name === "AbortError" || e.code === "run.stopped");
      const signal = await entered.promise;
      assert.deepEqual(
        manager.running().map((row) => row.conversationId),
        [id],
      );
      if (task !== "automatic")
        assert.equal((await manager.steer(target, "别排队", id)).queued, false);
      let idle = false;
      const waiting = manager.idle(target, id).then(() => {
        idle = true;
      });
      await tick();
      assert.equal(idle, false);
      await (task === "handoff" ? manager.dispose() : manager.stop(target, id));
      assert.equal(signal.aborted, true);
      late.resolve();
      await Promise.all([waiting, settled]);
      assert.equal(idle, true);
      assert.deepEqual(manager.running(), []);
      assert.equal(
        events.some((e) => e.event.type === "compacted"),
        false,
      );
      assert.equal((await store.list(target)).length, 1);
      const stored = await store.open(target, id);
      assert.equal(stored.compactionState, undefined);
      assert.equal(activeMessages(stored).length, task === "automatic" ? 5 : 4);
      assert.equal((await manager.view(target, { conversationId: id })).busy, false);
      if (task === "automatic") assert.deepEqual(endReasons(events), ["cancelled"]);
      await manager.dispose();
    }),
  );
}

test("SQLite 检查点写失败不发布幽灵记录、不重试失败保存，下次发送只继承已落盘消息", async () =>
  fixture(async ({ dir, target, store }) => {
    const id = (await store.create(target, { title: "已存在" })).id;
    let saves = 0,
      failAt = 1;
    const requests = [];
    const { manager, events } = createTestSessionManager(dir, {
      store: {
        ...store,
        async save(conv) {
          if (++saves === failAt) throw new Error("模拟写入失败");
          await store.save(conv);
        },
      },
      port: () =>
        createFakeAgentPort(async (req) => {
          requests.push(req.messages.map((m) => m.text).join("\n"));
          return answer(requests.length === 1 ? "未提交的模型结果" : "已提交的模型结果");
        }),
    });
    const view = () => manager.view(target, { conversationId: id });
    const send = (text) => manager.send(target, { conversationId: id, text });
    await assert.rejects(send("未提交输入"), /模拟写入失败/);
    assert.equal((await view()).total, 0);
    assert.equal(activeMessages(await store.open(target, id)).length, 0);
    assert.equal(requests.length, 0);
    failAt = 3;
    await send("已提交的问题");
    await manager.idle(target, id);
    assert.equal(saves, 3);
    assert.deepEqual(endReasons(events), ["failed"]);
    assert.equal((await view()).total, 1);
    assert.equal(activeMessages(await store.open(target, id)).length, 1);
    await send("重试");
    await manager.idle(target, id);
    assert.doesNotMatch(requests.at(-1), /未提交输入|未提交的模型结果/);
    assert.match(requests.at(-1), /已提交的问题/);
    const base = await view();
    for (const fail of [
      () => manager.manage(target, { action: "rename", conversationId: id, title: "未提交改名" }),
      () => manager.manage(target, { action: "archive", conversationId: id, archived: true }),
      () => manager.fork(target, base.messages[0].id, "未提交分支", id),
      () =>
        manager.manage(target, {
          action: "decide_proposal",
          conversationId: id,
          proposalId: "p",
          decision: "applying",
        }),
      () => manager.compact(target, "", id),
      () => manager.handoff(target, { conversationId: id }),
    ]) {
      failAt = saves + 1;
      await assert.rejects(fail(), /模拟写入失败/);
      const current = await view();
      for (const key of [
        "title",
        "archived",
        "branches",
        "messages",
        "proposalDecisions",
        "compactionEpoch",
      ]) {
        assert.deepEqual(current[key], base[key], key);
      }
      assert.equal((await store.list(target)).length, 1);
    }
    await manager.dispose();
  }));

test("同一槽内模型推理与作者裁决并发，轮次快照不能覆盖新决定", async () =>
  fixture(async ({ dir, target, store }) => {
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    const { manager } = createTestSessionManager(dir, {
      store,
      port: () =>
        createFakeAgentPort(async () => {
          entered.resolve();
          await release.promise;
          return answer();
        }),
    });
    const { conversationId } = await manager.send(target, { text: "检查并发" });
    await entered.promise;
    await manager.manage(target, {
      action: "decide_proposal",
      conversationId,
      proposalId: "p",
      decision: "applied",
    });
    release.resolve();
    await manager.idle(target, conversationId);
    assert.equal((await store.open(target, conversationId)).proposalDecisions.p, "applied");
    assert.equal((await manager.view(target)).proposalDecisions.p, "applied");
    await manager.dispose();
  }));

test("自动压缩期间作者并发裁决提案：保留裁决且不打断当前生成轮次", async () =>
  fixture(async ({ dir, target, store }) => {
    const id = await seed(store, target);
    const compactEntered = Promise.withResolvers();
    const compactRelease = Promise.withResolvers();
    let compactCalls = 0;
    const { manager, events } = createTestSessionManager(dir, {
      store,
      context: () => ({
        enabled: true,
        budget: 1,
        keepRecentTokens: 12,
        triggerPercent: 70,
      }),
      port: () =>
        createFakeAgentPort(async (req) => {
          if (req.tools.length === 0) {
            compactCalls++;
            if (compactCalls === 1) {
              compactEntered.resolve();
              await compactRelease.promise;
            }
            return answer(summary);
          }
          return answer("并发裁决后继续生成的正文");
        }),
    });
    await manager.send(target, { conversationId: id, text: "触发自动压缩" });
    await compactEntered.promise;
    await manager.manage(target, {
      action: "decide_proposal",
      conversationId: id,
      proposalId: "p-concurrent",
      decision: "applied",
    });
    compactRelease.resolve();
    await manager.idle(target, id);
    assert.deepEqual(endReasons(events), ["done"]);
    const stored = await store.open(target, id);
    assert.equal(stored.proposalDecisions?.["p-concurrent"], "applied");
    assert.match(activeMessages(stored).at(-1).text, /继续生成的正文/);
    await manager.dispose();
  }));

test("完成 48 个会话后可回收最旧槽，跨作品保存的 active 指针也不固定整个载荷", async () =>
  fixture(async ({ dir, target, store }) => {
    for (const multiple of [false, true]) {
      let opens = 0;
      const { manager } = createTestSessionManager(dir, {
        store: {
          ...store,
          async open(...args) {
            opens++;
            return store.open(...args);
          },
        },
      });
      let first;
      for (let i = 0; i < 48; i++) {
        const book = multiple ? { ...target, path: target.path + "-" + i } : target;
        const { id } = await manager.newConversation(book, { title: "测试" + i });
        first ??= { book, id };
        await manager.send(book, { conversationId: id, text: "检查" });
        await manager.idle(book, id);
      }
      const before = opens;
      assert.equal((await manager.view(first.book, { conversationId: first.id })).total, 2);
      assert.equal(opens, before + 1);
      await manager.dispose();
    }
  }));

test("SQLite 多分支跨纪元压缩：只把未决 ID 告知模型；保留长卡与处理中回执，不恢复已处理卡", async () =>
  fixture(async ({ dir, target, store }) => {
    const conv = await store.create(target, { title: "提案" });
    const id = conv.id;
    const body = "仅供宿主".repeat(9000);
    appendMessage(conv, { role: "user", id: "intro", text: "合成数据".repeat(2000), at: 1 });
    for (const [i, key] of ["accepted", "discarded", "inflight", "pending"].entries()) {
      const proposal = {
        id: key,
        kind: "fanqie.chapter.save",
        title: "提案",
        fields: [],
        payload: { body },
      };
      appendMessage(conv, {
        role: "assistant",
        id: "a" + key,
        at: 2 + i * 2,
        text: "",
        toolCalls: [{ name: "propose", id: key, args: {} }],
      });
      appendMessage(conv, {
        role: "tool",
        id: "r" + key,
        at: 3 + i * 2,
        name: "propose",
        callId: key,
        isError: false,
        text: "{}",
        hostText: JSON.stringify({ proposal }),
      });
    }
    appendMessage(conv, { role: "user", id: "latest", text: "第一轮保留".repeat(800), at: 11 });
    await store.save(conv);
    const requests = [];
    const create = () =>
      createTestSessionManager(dir, {
        store,
        modeSpec: { ...createSimpleModeSpec(), proposalKinds: ["fanqie.chapter.save"] },
        port: () =>
          createFakeAgentPort(async (req) => {
            requests.push(JSON.stringify(req.messages));
            return answer(req.tools.length ? "好的" : summary);
          }),
      }).manager;
    let manager = create();
    const decide = (proposalId, decision) =>
      manager.manage(target, {
        action: "decide_proposal",
        conversationId: id,
        proposalId,
        decision,
      });
    await decide("accepted", "applied");
    await decide("discarded", "dismissed");
    await decide("inflight", "applying");
    await assert.rejects(decide("inflight", "applying"), { code: "storage.conflict" });
    const forked = await manager.fork(target, "latest", "平行分支", id);
    const branchId = forked.activeBranchId;
    const result = await manager.compact(target, "", id);
    assert.ok(result.tokensAfter < result.tokensBefore);
    assert.match(result.summary, /pending/);
    assert.doesNotMatch(result.summary, /accepted|discarded|inflight/);
    await manager.dispose();
    manager = create();
    const reboot = await manager.view(target, { conversationId: id, branchId });
    const cards = reboot.messages.flatMap((m) => m.proposals ?? []);
    assert.deepEqual(
      cards.map((c) => c.id),
      ["inflight", "pending"],
    );
    assert.equal(cards.at(-1).payload.body, body);
    assert.equal(reboot.proposalDecisions.inflight, "applying");
    await decide("inflight", "applied");
    await manager.send(target, { conversationId: id, text: "保留最新一轮" });
    await manager.idle(target, id);
    await manager.compact(target, "", id);
    const stored = await store.open(target, id);
    const state = resolveBranchCompactionState(stored);
    assert.equal(state.epoch, 2);
    assert.deepEqual(
      state.pendingProposals.map((p) => p.id),
      ["pending"],
    );
    assert.deepEqual(
      activeMessages(stored)[0].pendingCards.map((c) => c.id),
      ["pending"],
    );
    assert.equal(activeMessages(stored)[0].pendingCards[0].payload.body, body);
    assert.equal(
      (await manager.view(target, { conversationId: id, branchId: "main" })).messages.flatMap(
        (m) => m.proposals ?? [],
      ).length,
      4,
    );
    assert.equal(requests.length, 3);
    assert.doesNotMatch(requests.join(""), /仅供宿主|pendingCards|hostText/);
    await manager.dispose();
  }));

test("压缩净收益与目标窗口双闸：摘要反增或仍塞不下时保留原消息树，只记实际用量", async () =>
  fixture(async ({ dir, target, store }) => {
    for (const short of [true, false]) {
      const id = await seed(store, target, !short);
      const before = await store.open(target, id);
      const { manager, events } = createTestSessionManager(dir, {
        store,
        port: () =>
          createFakeAgentPort(async () =>
            answer(short ? JSON.stringify({ activeTask: "重复".repeat(300) }) : summary),
          ),
        bindingForTier: (tier) => ({
          connection: "test",
          model: "m",
          contextWindow: !short && tier === "primary" ? 520 : 16000,
          maxTokens: 1024,
        }),
      });
      const res = await manager.compact(target, "", id);
      assert.equal(res.skipped, short ? "not_smaller" : "window_too_small");
      assert.equal(res.tokensAfter, res.tokensBefore);
      assert.equal(res.summaryTokens, 9);
      const after = await store.open(target, id);
      assert.deepEqual(after.nodes, before.nodes);
      assert.equal(after.usage.output, before.usage.output + 2);
      assert.equal(after.compactionState, undefined);
      assert.equal(
        events.some((e) => e.event.type === "compacted"),
        false,
      );
      await manager.dispose();
    }
  }));

test("摘要按 fast 模型真实输入预算裁剪；交接新建与会话指针持久指向完整胶囊", async () =>
  fixture(async ({ dir, target, store }) => {
    const id = await seed(store, target);
    const calls = [];
    const { manager } = createTestSessionManager(dir, {
      store,
      bindingForTier: (tier) => ({
        connection: "test",
        model: tier,
        contextWindow: tier === "fast" ? 2400 : 128000,
        maxTokens: 1024,
      }),
      port: () =>
        createFakeAgentPort(async (req) => {
          calls.push(req);
          return answer(summary);
        }),
    });
    await assert.rejects(manager.compact(target, "锁定".repeat(3000), id), {
      code: "model.context_overflow",
    });
    assert.equal(calls.length, 0);
    const instructions = "保留作者要求".repeat(120);
    const result = await manager.compact(target, instructions, id);
    assert.ok(result.tokensAfter < result.tokensBefore);
    const req = calls[0];
    assert.equal(req.model, "fast");
    assert.ok(req.messages[0].text.includes(instructions));
    assert.ok(
      contextTokens(req.system, req.messages, req.tools, req.model) +
        requestOverhead(1) +
        req.maxOutput <=
        2400,
    );
    const handoff = await manager.handoff(target, { conversationId: id });
    await manager.dispose();
    const reopened = await createConversationStore(dir, createFakeClock()).current(target);
    assert.equal(reopened.id, handoff.conversation.id);
    assert.equal(reopened.handoffFrom.fromConversationId, id);
    assert.ok(activeMessages(reopened)[0].text.includes(handoff.summary));
  }));

test("显式切换会话发送时同步持久化指针；冷开预留期间不能并发删除", async () =>
  fixture(async ({ dir, target, store }) => {
    const first = await seed(store, target);
    const second = await seed(store, target);
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    const { manager } = createTestSessionManager(dir, {
      store: {
        ...store,
        async open(...args) {
          entered.resolve();
          await release.promise;
          return store.open(...args);
        },
      },
    });
    const sending = manager.send(target, { conversationId: first, text: "继续第一条" });
    await entered.promise;
    await assert.rejects(manager.manage(target, { action: "delete", conversationId: first }), {
      code: "gate.denied",
    });
    assert.equal((await store.current(target)).id, second);
    release.resolve();
    await sending;
    await manager.idle(target, first);
    assert.equal((await store.current(target)).id, first);
    await manager.dispose();
  }));
