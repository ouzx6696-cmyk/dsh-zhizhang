import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  activeMessages,
  appendMessage,
  compactConversation,
  createConversationStore,
  setBranchCognitivePhase,
  visibleMessages,
} from "@zhizhang/agent";
import { createConcurrencyLimiter } from "@zhizhang/core/model";
import { obj } from "@zhizhang/core/schema";
import { defineTool } from "@zhizhang/core/tool";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import { createSimpleModeSpec, createTestSessionManager } from "../../support/harness.mjs";

test("审改私有阶段的消息离开阶段后不进入下一次模型请求，作者消息仍保留", async () => {
  await withTempDir("zz-private-history-", async (dir) => {
    const target = { mode: "fanqie", path: path.join(dir, "work") };
    const requests = [];
    let portTurns = 0;
    const phaseSpec = {
      defaultPhase: "write",
      phases: [
        { id: "write", label: "写手态", directive: "只写公开正文。" },
        { id: "edit", label: "审改态", directive: "只做审改。", privateHistory: true },
      ],
    };
    const modeSpec = {
      ...createSimpleModeSpec([], { anchor: "【私有历史测试锚点】" }),
      phases: phaseSpec,
    };
    const { manager, store } = createTestSessionManager(dir, {
      modeSpec: () => modeSpec,
      port: () => ({
        async turn(req) {
          requests.push(req);
          portTurns += 1;
          const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.text ?? "";
          const text = lastUser.includes("请审改")
            ? "审改私有推理。"
            : lastUser.includes("回到写手")
              ? "回到写手。"
              : "公开回答。";
          return {
            text,
            toolCalls: [],
            usage: { input: 40, cachedInput: 0, output: 8 },
            cost: 0,
          };
        },
      }),
    });

    await manager.send(target, { text: "起草公开章节", cognitivePhase: "write" });
    await manager.idle(target);
    await manager.send(target, { text: "请审改这一章", cognitivePhase: "edit" });
    await manager.idle(target);
    await manager.send(target, { text: "回到写手继续", cognitivePhase: "write" });
    await manager.idle(target);

    const view = await manager.view(target);
    const conv = await store.open(target, view.conversationId);
    const privateReply = Object.values(conv.nodes).find(
      (msg) => msg.role === "assistant" && msg.text.includes("审改私有推理。"),
    );
    assert.ok(privateReply, "审改阶段的代理消息应已持久化");
    assert.equal(privateReply.private, true);
    assert.equal(privateReply.phase, "edit");
    const authorMessage = Object.values(conv.nodes).find(
      (msg) => msg.role === "user" && msg.text.includes("请审改这一章"),
    );
    assert.ok(authorMessage);
    assert.notEqual(authorMessage.private, true);

    const hidden = requests.filter((req) =>
      req.messages.some((msg) => msg.role === "user" && msg.text.includes("回到写手继续")),
    );
    assert.ok(hidden.length > 0);
    for (const req of hidden) {
      const texts = req.messages.map((msg) => msg.text ?? "").join("\n");
      assert.equal(texts.includes("审改私有推理。"), false);
      assert.ok(texts.includes("公开回答。"), "此前公开阶段的回答应保留");
      assert.ok(texts.includes("请审改这一章"), "作者在私有阶段输入的内容应保留");
    }
    assert.ok(portTurns >= 3);

    await manager.dispose();
  });
});

test("私有工具调用成组隐藏，公开刚被引用的私有工具结果不会留下悬空调用", async () => {
  await withTempDir("zz-private-tool-", async (dir) => {
    const clock = createFakeClock();
    const store = createConversationStore(path.join(dir, "sessions"), clock);
    const conv = await store.create({ mode: "fanqie", path: path.join(dir, "work") });
    setBranchCognitivePhase(conv, "write");
    appendMessage(conv, { role: "user", id: "u1", text: "公开请求", at: 1 });
    appendMessage(conv, {
      role: "assistant",
      id: "a1",
      text: "公开调用",
      toolCalls: [{ id: "call-1", name: "tool", args: {} }],
      at: 2,
    });

    setBranchCognitivePhase(conv, "edit");
    conv.privateHistoryPhase = "edit";
    appendMessage(conv, {
      role: "tool",
      id: "t1",
      callId: "call-1",
      name: "tool",
      text: "私有工具结果",
      isError: false,
      at: 3,
    });
    appendMessage(conv, {
      role: "assistant",
      id: "a2",
      text: "私有推理",
      toolCalls: [],
      at: 4,
    });
    appendMessage(conv, { role: "user", id: "u2", text: "作者审改要求", at: 5 });

    const inEdit = visibleMessages(conv);
    assert.ok(inEdit.some((msg) => msg.id === "a1"));
    assert.ok(inEdit.some((msg) => msg.id === "t1"));
    assert.ok(inEdit.some((msg) => msg.id === "a2"));
    assert.ok(inEdit.some((msg) => msg.id === "u2"));

    setBranchCognitivePhase(conv, "write");
    conv.privateHistoryPhase = undefined;
    appendMessage(conv, { role: "user", id: "u3", text: "回到写手", at: 6 });
    const visible = visibleMessages(conv);
    assert.ok(visible.some((msg) => msg.id === "u1"));
    assert.ok(visible.some((msg) => msg.id === "u2"));
    assert.ok(visible.some((msg) => msg.id === "u3"));
    assert.equal(
      visible.some((msg) => msg.id === "t1"),
      false,
    );
    assert.equal(
      visible.some((msg) => msg.id === "a2"),
      false,
    );
    assert.equal(
      visible.some((msg) => msg.id === "a1"),
      false,
    );

    appendMessage(conv, {
      role: "assistant",
      id: "a3",
      text: "公开调用二",
      toolCalls: [{ id: "call-2", name: "tool", args: {} }],
      at: 7,
    });
    appendMessage(conv, {
      role: "tool",
      id: "t2",
      callId: "call-2",
      name: "tool",
      text: "公开结果二",
      isError: false,
      at: 8,
    });
    const afterPublicPair = visibleMessages(conv);
    assert.ok(afterPublicPair.some((msg) => msg.id === "a3"));
    assert.ok(afterPublicPair.some((msg) => msg.id === "t2"));
  });
});

test("离开私有阶段后的压缩输入与持久摘要都不含私有消息，并清掉隐藏节点", async () => {
  await withTempDir("zz-private-compact-", async (dir) => {
    const clock = createFakeClock();
    const store = createConversationStore(dir, clock);
    const conv = await store.create({ mode: "fanqie", path: path.join(dir, "work") });
    setBranchCognitivePhase(conv, "write");
    appendMessage(conv, { role: "user", id: "u1", text: "公开历史", at: 1 });
    appendMessage(conv, {
      role: "assistant",
      id: "a1",
      text: "公开回答".repeat(400),
      toolCalls: [],
      at: 2,
    });
    setBranchCognitivePhase(conv, "edit");
    conv.privateHistoryPhase = "edit";
    appendMessage(conv, { role: "user", id: "u2", text: "作者审改要求", at: 3 });
    appendMessage(conv, {
      role: "assistant",
      id: "a2",
      text: "私有推理".repeat(400),
      toolCalls: [],
      at: 4,
    });
    appendMessage(conv, {
      role: "assistant",
      id: "a3",
      text: "",
      toolCalls: [{ id: "call-private", name: "tool", args: {} }],
      at: 5,
    });
    appendMessage(conv, {
      role: "tool",
      id: "t3",
      callId: "call-private",
      name: "tool",
      text: "私有工具结果",
      isError: false,
      at: 6,
    });
    setBranchCognitivePhase(conv, "write");
    conv.privateHistoryPhase = undefined;
    appendMessage(conv, { role: "user", id: "u3", text: "回到写手", at: 7 });
    await store.save(conv);

    let compactInput = "";
    const compacted = await compactConversation(
      {
        clock,
        store,
        limiter: () => createConcurrencyLimiter({ globalConcurrency: 2, perRunConcurrency: 2 }),
        port: () => ({
          async turn(req) {
            compactInput = req.messages.map((message) => message.text ?? "").join("\n");
            return {
              text: "公开摘要",
              toolCalls: [],
              usage: { input: 10, cachedInput: 0, output: 5 },
              cost: 0,
            };
          },
        }),
        binding: () => ({ connection: "c", model: "m", maxTokens: 4096 }),
        context: () => ({ enabled: true, triggerPercent: 85, budget: 0, keepRecentTokens: 500 }),
        nextId: (prefix) => `${prefix}-n`,
        emit: () => undefined,
      },
      conv,
      "fanqie:test",
      "system",
      { force: true },
    );

    assert.equal(compactInput.includes("私有推理"), false);
    assert.equal(compactInput.includes("私有工具结果"), false);
    assert.equal(compacted.summary.includes("私有推理"), false);
    assert.equal(compacted.summary.includes("私有工具结果"), false);
    const after = activeMessages(conv);
    assert.ok(after.some((message) => message.role === "user" && message.text === "回到写手"));
    assert.equal(
      after.some((message) =>
        ["私有推理", "私有工具结果"].some((needle) => (message.text ?? "").includes(needle)),
      ),
      false,
    );
  });
});

test("任务路由的工具白名单真正作用于模型工具表", async () => {
  await withTempDir("zz-task-tools-", async (dir) => {
    const target = { mode: "fanqie", path: path.join(dir, "work") };
    const requests = [];
    let portCalls = 0;
    const fakeDraft = defineTool({
      name: "draft_stage",
      description: "本任务不应允许的工具",
      roles: ["lead"],
      readonly: false,
      params: obj({}),
      run: async () => ({ staged: true }),
    });
    const task = {
      id: "permission-test",
      skillId: "write-chapter",
      requiredDocs: [],
      conditionalDocs: [],
      allowedTools: ["skill_load"],
      deliverable: "只允许加载技能",
      stop: "测试结束",
    };
    const base = createSimpleModeSpec([fakeDraft], { anchor: "【路由权限测试】" });
    const modeSpec = {
      ...base,
      resolveTask: (command) => (command === task.id ? task : undefined),
    };
    const { manager, events } = createTestSessionManager(dir, {
      modeSpec: () => modeSpec,
      port: () => ({
        async turn(req) {
          requests.push(req);
          portCalls += 1;
          if (portCalls === 1)
            return {
              text: "",
              toolCalls: [{ id: "forbidden-call", name: "draft_stage", args: {} }],
              usage: { input: 20, cachedInput: 0, output: 8 },
              cost: 0,
            };
          return {
            text: "完成。",
            toolCalls: [],
            usage: { input: 20, cachedInput: 0, output: 8 },
            cost: 0,
          };
        },
      }),
    });

    await manager.send(target, { text: "执行受限任务", skillCommand: task.id });
    await manager.idle(target);

    assert.ok(requests.length >= 2);
    const tools = requests[0].tools.map((tool) => tool.name);
    assert.ok(tools.includes("skill_load"));
    assert.equal(tools.includes("draft_stage"), false);
    const ends = events.filter(
      (event) =>
        event.kind === "session" &&
        event.event.type === "tool" &&
        event.event.phase === "end" &&
        event.event.name === "draft_stage",
    );
    assert.equal(ends.length, 1);
    assert.equal(ends[0].event.isError, true);
    await manager.dispose();
  });
});
