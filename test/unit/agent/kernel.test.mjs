import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUserTurnText,
  contextTokens,
  createLoopGuardState,
  mergeCompactionState,
  parseConversation,
  repairOrphanedToolCalls,
  resolvePiProviderId,
  stripInjectedSkillTags,
  toChatMessages,
} from "@zhizhang/agent";
import { isAppError } from "@zhizhang/core/errors";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { obj } from "@zhizhang/core/schema";
import { defineTool } from "@zhizhang/core/tool";
import { piModelCatalog } from "../../../apps/desktop/src/session/pi-adapter.js";
import {
  isLengthContextOverflow,
  shouldEnableReasoning,
} from "../../../apps/desktop/src/session/pi-helpers.js";
import { extractDeterministicFacts } from "../../../packages/agent/src/compaction-state.js";
import { parseConversation as parseConvDetailed } from "../../../packages/agent/src/history-parse.js";
import {
  buildPhaseDirectiveBlock,
  bumpRevisionRound,
  isReferenceBlockedInPhase,
  isSkillBlockedInPhase,
  normalizeRevisionRounds,
  parsePhaseTag,
  resolveSubagentPhase,
  resolveTurnPhase,
} from "../../../packages/agent/src/phase.js";
import { computeWorkspaceDelta } from "../../../packages/agent/src/prefix-engine.js";
import { advanceLoopGuard, runTool } from "../../../packages/agent/src/tools.js";
import { replaceActiveBranchWithSummary } from "../../../packages/agent/src/tree.js";
import { createFakeClock } from "../../support/clock.mjs";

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

test("pi-messages / pi-helpers: provider 映射、推理开关、断链修补与上下文超限区分", async () => {
  assert.equal(resolvePiProviderId("kimi"), "moonshotai-cn");
  assert.equal(resolvePiProviderId("qwen"), "qwen-token-plan-cn");
  assert.equal(resolvePiProviderId("glm"), "zai-coding-cn");
  assert.equal(resolvePiProviderId("gemini"), "google");
  assert.equal(resolvePiProviderId("claude"), "anthropic");

  assert.equal(shouldEnableReasoning("deepseek-reasoner", undefined, undefined), true);
  assert.equal(shouldEnableReasoning("qwen-max", false, "low"), true);
  assert.equal(shouldEnableReasoning("qwen-max", false, "off"), false);
  assert.equal(shouldEnableReasoning("plain-chat", undefined, undefined), false);

  assert.equal(
    isLengthContextOverflow({ input: 12_000, cacheRead: 2000, output: 4096 }, 128_000, 4096),
    false,
  );
  assert.equal(
    isLengthContextOverflow({ input: 127_900, cacheRead: 0, output: 40 }, 128_000, 4096),
    true,
  );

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
});

test("toChatMessages 投影 thinking 合并、提案卡、子代理多分支及标签剥离", () => {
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

  const proposal = {
    id: "p-1",
    kind: "fanqie.bible",
    title: "林深",
    summary: "s",
    fields: [],
    payload: {},
  };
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
      text: JSON.stringify({ proposal }),
      isError: false,
      at: 3,
    },
  ]);
  assert.equal(projected.length, 2);
  assert.equal(projected[1].proposals?.length, 1);
  assert.equal(projected[1].proposals[0].kind, "fanqie.bible");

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
          artifacts: [{ kind: "candidate", id: "cand-a", title: "候选稿 A", chapterId: "ch-001" }],
          proposals: [proposal],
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

  assert.equal(
    stripInjectedSkillTags(
      '<injected_skill id="write-chapter" command="write">body</injected_skill>\n\n写第3章',
    ),
    "写第3章",
  );
});

test("agent 压缩状态合并、确定性事实抽取、损坏树恢复与 contextTokens 统计", () => {
  const baseTokens = contextTokens("sys", []);
  const withToolsTokens = contextTokens(
    "sys",
    [],
    [{ name: "t1", description: "desc", parameters: { type: "object", properties: {} } }],
  );
  assert.ok(withToolsTokens > baseTokens);

  // 压缩保留最新决策（>16 条时淘汰最旧）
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

  // tt_draft_stage 抽取与 >12 个 loadedSkills 全量保活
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

  const manySkillMsgs = Array.from({ length: 15 }, (_, idx) => ({
    id: `t-${idx}`,
    role: "tool",
    callId: `c-${idx}`,
    name: "skill_load",
    text: JSON.stringify({ ok: true, skillId: `skill-${idx}` }),
    isError: false,
    at: idx + 1,
  }));
  assert.equal(extractDeterministicFacts(manySkillMsgs).loadedSkills.length, 15);

  // 损坏会话节点告警与禁删孤儿节点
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
      "m-2": { id: "m-2", parentId: "m-1", role: "assistant", text: "回复", toolCalls: [], at: 2 },
      "m-bad-role": { id: "m-bad-role", role: "unknown_role", text: "坏节点", at: 3 },
      "m-no-id": { role: "user", text: "缺 ID", at: 4 },
      "m-orphan": { id: "m-orphan", parentId: "m-gone", role: "user", text: "孤儿", at: 5 },
    },
    branches: [],
  });
  const parsed = parseConvDetailed(corruptRaw, "c-corrupt.json");
  assert.ok(parsed.parseWarnings && parsed.parseWarnings.length >= 2);
  assert.equal(parsed.activeLeafId, "m-2");
  replaceActiveBranchWithSummary(
    parsed,
    { id: "m-sum", role: "summary", text: "摘要", at: 10, replaced: 1 },
    [parsed.nodes["m-2"]],
    (p) => `${p}-x`,
  );
  assert.ok(parsed.nodes["m-orphan"]);

  // 未知写作模式在 parseConversation 时显式拦截
  const badConv = JSON.stringify({
    format: FORMAT_VERSION,
    id: "c_bad",
    target: { mode: "podcast", path: "/tmp/p" },
    nodes: {},
  });
  assert.throws(
    () => parseConversation(badConv, "bad.json", { isSupportedMode: (m) => m === "fanqie" }),
    (err) => isAppError(err, "storage.format_unsupported"),
  );
});

test("agent loopGuard（周期-1 与周期-2 震荡拦截）及 runTool 超长输出预算截断", async () => {
  // 周期-1 重复 3 次拦截
  let guard = { fingerprint: "", repeats: 0 };
  const callA = [{ id: "1", name: "work_read", args: { b: 2, a: 1 } }];
  const callASame = [{ id: "2", name: "work_read", args: { a: 1, b: 2 } }];
  const callB = [{ id: "3", name: "work_read", args: { a: 2, b: 2 } }];
  guard = advanceLoopGuard(guard, callA, [false]);
  assert.equal(guard.tripped, false);
  guard = advanceLoopGuard(guard, callASame, [false]);
  assert.equal(guard.repeats, 2);
  guard = advanceLoopGuard(guard, callB, [false]);
  assert.equal(guard.repeats, 1);
  guard = advanceLoopGuard(guard, callASame, [false]);
  guard = advanceLoopGuard(guard, callASame, [false]);
  guard = advanceLoopGuard(guard, callASame, [false]);
  assert.equal(guard.tripped, true);

  // 周期-2 震荡（A→B→A→B）第 4 轮拦截
  let osc = createLoopGuardState();
  const c1 = [{ id: "1", name: "chapter_read", args: { id: "ch-001" } }];
  const c2 = [{ id: "2", name: "quality_gate", args: { id: "ch-001" } }];
  osc = advanceLoopGuard(osc, c1, [false]);
  osc = advanceLoopGuard(osc, c2, [false]);
  osc = advanceLoopGuard(osc, c1, [false]);
  assert.equal(osc.tripped, false);
  osc = advanceLoopGuard(osc, c2, [false]);
  assert.equal(osc.tripped, true);

  // runTool 截断
  const bigTool = defineTool({
    name: "big_echo",
    description: "返回超长文本",
    roles: ["assistant"],
    readonly: true,
    params: obj({}),
    run: async () => ({ text: "甲".repeat(30_000) }),
    render: (v) => v.text,
  });
  const outcome = await runTool(
    [bigTool],
    { id: "call-1", name: "big_echo", args: {} },
    { role: "assistant", target: { mode: "fanqie", path: "/tmp" }, clock: createFakeClock() },
  );
  assert.equal(outcome.isError, false);
  assert.ok(outcome.text.length < 25_000);
  assert.ok(outcome.text.includes("已按预算截断"));
});

test("agent 认知阶段纯函数解析、清场拦截、1轮审改计数与纯只读 computeWorkspaceDelta", async () => {
  const phaseSpec = {
    defaultPhase: "write",
    phases: [
      {
        id: "plan",
        label: "构盘态",
        directive: "只做排纲结算，不写正文。",
        skillIds: ["plan-book", "plan-outline"],
        blockedSkillIds: ["write-chapter", "revise-chapter"],
        subagentKinds: ["planner"],
      },
      {
        id: "write",
        label: "写手态",
        directive: "专心写活人正文，不混载审改手册。",
        skillIds: ["write-chapter"],
        blockedSkillIds: ["revise-chapter", "review-chapter"],
        blockedReferences: ["edit.md", "references/audit/*"],
        bounceBackHint: "若发现纲要硬伤，跳回构盘态。",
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

  // 优先级：explicit > skill > current > default
  const rDefault = resolveTurnPhase({ spec: phaseSpec });
  assert.equal(rDefault.policy?.id, "write");
  assert.equal(rDefault.reason, "default");

  const rSkill = resolveTurnPhase({
    spec: phaseSpec,
    currentPhase: "write",
    skillCommand: "/revise-chapter",
  });
  assert.equal(rSkill.policy?.id, "edit");
  assert.equal(rSkill.previousPhase, "write");
  assert.equal(rSkill.changed, true);
  assert.equal(rSkill.reason, "skill");

  const rExplicit = resolveTurnPhase({
    spec: phaseSpec,
    currentPhase: "edit",
    requestedPhase: "plan",
    skillCommand: "/write-chapter",
  });
  assert.equal(rExplicit.policy?.id, "plan");
  assert.equal(rExplicit.reason, "explicit");

  // 清场阻断与参考文档阻断
  const writePolicy = phaseSpec.phases[1];
  assert.equal(isSkillBlockedInPhase(writePolicy, "revise-chapter"), true);
  assert.equal(isSkillBlockedInPhase(writePolicy, "write-chapter"), false);
  assert.equal(isReferenceBlockedInPhase(writePolicy, "references/edit.md"), true);
  assert.equal(isReferenceBlockedInPhase(writePolicy, "references/audit/checklist.md"), true);
  assert.equal(isReferenceBlockedInPhase(writePolicy, "references/craft.md"), false);

  // 子代理阶段继承（显式 phase 优先，回退 subagentKinds）
  assert.equal(resolveSubagentPhase(phaseSpec, { kind: "drafter" })?.id, "write");
  assert.equal(resolveSubagentPhase(phaseSpec, { kind: "drafter", phase: "edit" })?.id, "edit");

  // 指令块构造、parsePhaseTag 与 stripInjectedSkillTags 剥离 <cognitive_phase>
  const directive = buildPhaseDirectiveBlock(phaseSpec.phases[2], {
    previousPhaseLabel: "写手态",
    reason: "switch",
  });
  assert.equal(parsePhaseTag(directive), "edit");
  assert.ok(directive.includes("最多执行 1 轮定点审改"));
  assert.equal(stripInjectedSkillTags(`${directive}\n\n请修第 3 章`), "请修第 3 章");

  // 审改计数（最多保留 16 个 scope，非法值过滤）
  const r1 = bumpRevisionRound(undefined, "ch-001");
  assert.equal(r1.round, 1);
  const r2 = bumpRevisionRound(r1.map, "ch-001");
  assert.equal(r2.round, 2);
  assert.deepEqual(normalizeRevisionRounds({ "ch-001": 1, bad: -1, str: "x" }), { "ch-001": 1 });

  // computeWorkspaceDelta 严格纯只读：不提前修改 conversation.lastDeltaSnapshot
  const conv = {
    format: FORMAT_VERSION,
    id: "c-pure",
    target: { mode: "fanqie", path: "/tmp/book" },
    title: "纯函数验证",
    created: "2026-12-01T00:00:00Z",
    updated: "2026-12-01T00:00:00Z",
    frozenAnchor: "anchor",
    frozenSkillIndex: "",
    lastDeltaSnapshot: "旧快照",
    activeLeafId: "",
    nodes: {},
    branches: [],
    usage: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, cost: null },
  };
  const deltaRes = await computeWorkspaceDelta(
    {
      modeSpec: () => ({
        mode: "fanqie",
        label: "测试",
        systemRules: [],
        tools: () => [],
        buildWorkAnchor: async () => "anchor",
        buildDeltaSnapshot: async () => ({ hash: "h2", text: "新快照内容" }),
      }),
      skillRoots: () => ({}),
      toolCtx: () => ({
        role: "lead",
        target: conv.target,
        clock: createFakeClock(),
      }),
      preferences: () => "",
      readonly: () => false,
      collaborationMode: () => "standard",
    },
    conv,
    { freshlyFrozen: true },
  );
  assert.ok(deltaRes.delta && deltaRes.delta.includes("新快照内容"));
  assert.ok(deltaRes.snapshot.includes("新快照内容"));
  assert.equal(conv.lastDeltaSnapshot, "旧快照", "computeWorkspaceDelta 不得直接修改 conversation");
});
