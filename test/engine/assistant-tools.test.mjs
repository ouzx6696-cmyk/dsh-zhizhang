import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { closeAllPooledDbs } from "../support/fixtures.mjs";

const ROOT = process.cwd();
const desk = await importBundle("test/support/desktop-entry.ts");

async function treeHash(dir) {
  closeAllPooledDbs();
  const hash = createHash("sha256");
  async function walk(current) {
    for (const entry of (await fs.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else hash.update(`${path.relative(dir, full)}\n`).update(await fs.readFile(full));
    }
  }
  await walk(dir);
  return hash.digest("hex");
}

async function fanqieWork() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "zz-tools-"));
  const root = path.join(base, "长篇");
  await fs.mkdir(root, { recursive: true });
  const clock = createFakeClock();
  const ctx = {
    clock,
    locks: desk.createLockService(clock),
    inside: (p) => path.resolve(p),
    roots: () => ({
      fanqie: root,
      toutiao: path.join(base, "头条"),
      library: path.join(base, "拆书库"),
    }),
    skills: {
      builtin: (m) => path.join(ROOT, "packages", m, "skills"),
      userDir: path.join(base, "skills"),
    },
  };
  const run = (command, input) => desk.dispatchWorkbenchCommand({ command, input }, ctx);
  const { workPath } = await run("fanqie.work.create", {
    root,
    title: "夜航",
    premise: "",
    grade: "economy",
  });
  await run("fanqie.chapter.save", {
    work: workPath,
    chapter: "ch-001",
    base: "",
    body: "林川推开门。",
  });
  const candDir = path.join(workPath, "candidates", "ch-001");
  await fs.mkdir(candDir, { recursive: true });
  await fs.writeFile(path.join(candDir, "c1.md"), "# 夜雨\n\n候选正文。");
  return { base, workPath, clock, locks: ctx.locks };
}

test("番茄 10 个正交原子工具：只读工具零改动、沙箱暂存不碰正式稿、高权操作仅产提案", async () => {
  const { base, workPath, clock, locks } = await fanqieWork();
  try {
    const tools = desk.fanqieModule.tools("lead", { mode: "fanqie", path: workPath });
    assert.equal(tools.length, 10);
    const byName = (name) => tools.find((t) => t.name === name);
    for (const expected of [
      "work_read",
      "chapter_read",
      "bible_query",
      "work_search",
      "context_build",
      "quality_gate",
      "draft_stage",
      "plan_stage",
      "patch_propose",
      "propose_mutation",
    ]) {
      assert.ok(byName(expected), `missing fanqie tool ${expected}`);
    }

    const before = await treeHash(workPath);
    const patches = [];
    const staged = [];
    const ctx = {
      workspaceRoot: base,
      readonly: false,
      sessionId: "conv-v41-src",
      lock: locks,
      clock,
      skillRoots: { builtinDir: path.join(ROOT, "packages/fanqie/skills") },
      host: {
        navigate: () => {},
        suggestPatch: (p) => patches.push(p),
        stageArtifact: (n) => staged.push(n),
        notifyWorkspaceChanged: () => {},
        spawnSubagent: async () => {
          throw new Error("unused");
        },
      },
    };

    // 全部只读工具均成功且零写盘
    const overviewRes = await desk.executeTool(byName("work_read"), { scope: "overview" }, ctx);
    assert.equal(overviewRes.ok, true);
    assert.equal(typeof overviewRes.voiceSamplesCount, "number");
    assert.equal(overviewRes.lifecyclePulse?.stage, "golden_three");
    assert.equal(overviewRes.hotStateHealth?.present, false);
    assert.equal((await desk.executeTool(byName("chapter_read"), { scope: "list" }, ctx)).ok, true);
    const chRes = await desk.executeTool(
      byName("chapter_read"),
      { scope: "chapter", chapterId: "ch-001" },
      ctx,
    );
    assert.equal(chRes.ok, true);
    assert.equal(chRes.body, "林川推开门。");

    const escaped = await desk.executeTool(
      byName("chapter_read"),
      { scope: "chapter", chapterId: "../../outside" },
      ctx,
    );
    assert.deepEqual([escaped.ok, escaped.code], [false, "input.invalid"]);

    const missing = await desk.executeTool(
      byName("chapter_read"),
      { scope: "chapter", chapterId: "ch-404" },
      ctx,
    );
    assert.deepEqual([missing.ok, missing.code], [false, "input.not_found"]);

    assert.equal(
      (await desk.executeTool(byName("bible_query"), { scope: "as_of", position: 1 }, ctx)).ok,
      true,
    );
    assert.equal(
      (await desk.executeTool(byName("bible_query"), { scope: "audit", position: 1 }, ctx)).ok,
      true,
    );
    const searchRes = await desk.executeTool(
      byName("work_search"),
      { scope: "chapters", query: "推开门" },
      ctx,
    );
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.hits[0].chapterId, "ch-001");

    const techRes = await desk.executeTool(
      byName("work_search"),
      { scope: "techniques", query: "中段重复", limit: 4 },
      ctx,
    );
    assert.equal(techRes.ok, true);
    assert.ok(techRes.cards.length >= 1);

    assert.equal(
      (await desk.executeTool(byName("context_build"), { chapterId: "ch-001" }, ctx)).ok,
      true,
    );
    const draftCtxRes = await desk.executeTool(
      byName("context_build"),
      { chapterId: "ch-001", purpose: "draft", renderText: true },
      ctx,
    );
    assert.equal(draftCtxRes.ok, true);
    assert.equal(typeof draftCtxRes.prefixText, "string");
    assert.equal(typeof draftCtxRes.suffixText, "string");

    for (const scope of ["chapter", "seam", "panels", "profile_compare", "audit_refs"]) {
      const qg = await desk.executeTool(
        byName("quality_gate"),
        { scope, chapterId: "ch-001" },
        ctx,
      );
      assert.equal(qg.ok, true, `quality_gate scope=${scope} should succeed`);
    }
    const actGate = await desk.executeTool(
      byName("quality_gate"),
      { scope: "act", actId: "act-1" },
      ctx,
    );
    assert.equal(actGate.ok, true);
    assert.equal(actGate.acceptanceFourQuestions.length, 4);

    // propose_mutation 支持 hot_state 与 voice_sample
    const hotPropRes = await desk.executeTool(
      byName("propose_mutation"),
      {
        kind: "bible.upsert",
        bibleEntries: [
          {
            entryType: "hot_state",
            asOfChapter: 1,
            storyClock: "雨夜子时",
            freezeFrame: "老码头铁门刚被推开",
            presentCast: ["林川"],
          },
        ],
      },
      ctx,
    );
    assert.equal(hotPropRes.ok, true);
    assert.equal(hotPropRes.proposal.kind, "fanqie.bible");

    const voicePropRes = await desk.executeTool(
      byName("propose_mutation"),
      {
        kind: "bible.upsert",
        bibleEntries: [
          {
            entryType: "voice_sample",
            sample: "林川推开门，雨气扑面而来，檐角铜铃轻晃。",
          },
          {
            entryType: "knowledge",
            fact: "码头铁门刚刷过蓝漆",
            holder: "林川",
            knowledgeLevel: "知情",
            since: 1,
            readerSeen: true,
            provableEvidence: "袖口蹭着湿蓝漆",
          },
        ],
      },
      ctx,
    );
    assert.equal(voicePropRes.ok, true);
    assert.equal(voicePropRes.proposal.kind, "fanqie.bible");
    const knowOp = voicePropRes.proposal.payload.ops.find((o) => o.type === "knowledge.set");
    assert.equal(knowOp?.row?.readerSeen, true);
    assert.equal(knowOp?.row?.provableEvidence, "袖口蹭着湿蓝漆");

    const settingsPropRes = await desk.executeTool(
      byName("propose_mutation"),
      {
        kind: "work.settings",
        publishedThrough: "ch-001",
        dailyTargetChars: 4000,
      },
      ctx,
    );
    assert.equal(settingsPropRes.ok, true);
    assert.equal(settingsPropRes.proposal.kind, "fanqie.work.settings");
    assert.equal(settingsPropRes.proposal.payload.publishedThrough, "ch-001");
    assert.equal(settingsPropRes.proposal.payload.dailyTargetChars, 4000);

    // chapter.create 命中已有章节（含大小写别名）直接抛错不发卡片
    const dupCreate = await desk.executeTool(
      byName("propose_mutation"),
      { kind: "chapter.create", chapterId: "CH-001", chapterTitle: "撞名新章" },
      ctx,
    );
    assert.deepEqual([dupCreate.ok, dupCreate.code], [false, "storage.conflict"]);

    // review/finalize 携带当前章节 revision 基线；merge/library/outline 展示完整关键字段
    const reviewProp = await desk.executeTool(
      byName("propose_mutation"),
      {
        kind: "chapter.review",
        chapterId: "ch-001",
        reviewVerdict: "pass",
        reviewQuotes: ["引文1", "引文2", "引文3", "引文4"],
      },
      ctx,
    );
    assert.equal(reviewProp.ok, true);
    assert.ok(reviewProp.proposal.payload.base);
    assert.ok(reviewProp.proposal.fields.some((f) => f.label === "基于版本"));
    assert.ok(reviewProp.proposal.fields.some((f) => f.label.includes("共 4 条")));

    const finalizeProp = await desk.executeTool(
      byName("propose_mutation"),
      { kind: "chapter.finalize", chapterId: "ch-001" },
      ctx,
    );
    assert.equal(finalizeProp.ok, true);
    assert.equal(finalizeProp.proposal.payload.base, reviewProp.proposal.payload.base);

    const mergeProp = await desk.executeTool(
      byName("propose_mutation"),
      {
        kind: "chapter.merge",
        sourceChapterIds: ["ch-001", "ch-002"],
        renumberSubsequent: true,
      },
      ctx,
    );
    assert.equal(mergeProp.ok, true);
    assert.ok(
      mergeProp.proposal.fields.some((f) => f.label === "后续章节重排" && f.value.includes("是")),
    );

    const libCards = Array.from({ length: 8 }, (_, idx) => ({
      id: `card-${idx + 1}`,
      title: `技法 ${idx + 1}`,
      category: "hook",
      pattern: `模式 ${idx + 1}`,
      example: `示例 ${idx + 1}`,
      steps: ["步骤 1"],
      usage: "章末",
      mustNotCopy: ["禁止照搬"],
    }));
    const libSaveProp = await desk.executeTool(
      byName("propose_mutation"),
      { kind: "library.save", sourceId: "src-1", cards: libCards },
      ctx,
    );
    assert.equal(libSaveProp.ok, true);
    assert.ok(libSaveProp.proposal.fields.some((f) => f.value.includes("共 8 张")));
    assert.ok(libSaveProp.proposal.fields.length >= 10);

    const badSettings = await desk.executeTool(
      byName("propose_mutation"),
      { kind: "work.settings", publishedThrough: "第 30 章!!" },
      ctx,
    );
    assert.deepEqual([badSettings.ok, badSettings.code], [false, "input.invalid"]);

    // patch_propose 精确校验原句，不改盘
    const badPatch = await desk.executeTool(
      byName("patch_propose"),
      { chapterId: "ch-001", quote: "不存在的原句", replacement: "新句", rationale: "test" },
      ctx,
    );
    assert.deepEqual([badPatch.ok, badPatch.code], [false, "input.not_found"]);
    const goodPatch = await desk.executeTool(
      byName("patch_propose"),
      {
        chapterId: "ch-001",
        quote: "林川推开门。",
        replacement: "林川一把推开木门。",
        rationale: "动作增强",
      },
      ctx,
    );
    assert.equal(goodPatch.ok, true);
    assert.equal(patches.length, 1);

    // propose_mutation 产出提案卡而不写盘
    const propRes = await desk.executeTool(
      byName("propose_mutation"),
      { kind: "chapter.create", chapterId: "ch-002", chapterTitle: "暴雨" },
      ctx,
    );
    assert.equal(propRes.ok, true);
    assert.equal(propRes.proposal.kind, "fanqie.chapter");
    assert.equal(await treeHash(workPath), before, "只读与提案工具执行后作品目录应逐字节不变");

    // draft_stage 仅写入 candidates/ 沙箱，不改正式 chapters/ch-001.md
    const officialBefore = await fs.readFile(path.join(workPath, "chapters", "ch-001.md"), "utf8");
    const stagedRes = await desk.executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-001",
        title: "新标题",
        body: "林川推开木门，风灯骤灭，檐角铜铃在雨夜里轻轻摇晃，门外站着一道撑着油纸伞的黑影。".repeat(
          2,
        ),
      },
      ctx,
    );
    assert.equal(stagedRes.ok, true);
    assert.equal(staged.length, 1);
    const metaJson = JSON.parse(
      await fs.readFile(
        path.join(workPath, "candidates", "ch-001", `${stagedRes.candidateId}.meta.json`),
        "utf8",
      ),
    );
    assert.equal(metaJson.sourceConversationId, "conv-v41-src");

    // 沙箱新章（ch-002 尚未落盘正式 chapters/）可直接经 quality_gate(scope="seam", candidateId) 验接缝
    const stagedCh2 = await desk.executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-002",
        title: "第二章 雨夜",
        body: "清晨的阳光洒在旧城路面。林川推开门，檐角铜铃在雨夜里轻轻摇晃。".repeat(3),
      },
      ctx,
    );
    assert.equal(stagedCh2.ok, true);
    const candSeam = await desk.executeTool(
      byName("quality_gate"),
      { scope: "seam", chapterId: "ch-002", candidateId: stagedCh2.candidateId },
      ctx,
    );
    assert.equal(candSeam.ok, true);
    assert.equal(candSeam.prevChapterId, "ch-001");
    assert.ok(candSeam.issues.some((i) => i.kind === "weather_opener"));

    assert.equal(
      await fs.readFile(path.join(workPath, "chapters", "ch-001.md"), "utf8"),
      officialBefore,
    );
  } finally {
    closeAllPooledDbs();
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("头条 7 个正交原子工具：读状态/草稿/来源（忽略 -alt-）、质检与提案零直改正式稿", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "zz-tt-tools-"));
  try {
    const toutiaoRoot = path.join(base, "头条");
    const articleDir = path.join(toutiaoRoot, "tt-1");
    await fs.mkdir(path.join(articleDir, "drafts"), { recursive: true });
    await fs.mkdir(path.join(articleDir, "sources"), { recursive: true });
    await fs.writeFile(
      path.join(articleDir, "meta.json"),
      JSON.stringify({
        format: desk.FORMAT_VERSION,
        id: "tt-1",
        genre: "短图文",
        driver: "账本型",
        status: "初稿待改",
        rulesVersion: "4.0.0",
        history: [],
      }),
    );
    await fs.writeFile(path.join(articleDir, "drafts", "rev-001.md"), "# 标题\n\n正文");
    await fs.writeFile(
      path.join(articleDir, "drafts", "rev-002-alt-1.md"),
      "# 备选草稿\n\n不应被当成主稿",
    );
    await fs.writeFile(path.join(articleDir, "sources", "s1.txt"), "来源正文");
    await fs.writeFile(
      path.join(articleDir, "sources", "s1.json"),
      JSON.stringify({ id: "s1", kind: "paste" }),
    );

    const tools = desk.toutiaoModule.tools("lead", { mode: "toutiao", path: articleDir });
    assert.equal(tools.length, 7);
    const byName = (name) => tools.find((t) => t.name === name);
    const before = await treeHash(articleDir);
    const ctx = {
      workspaceRoot: base,
      readonly: false,
      lock: desk.createLockService(createFakeClock()),
      clock: createFakeClock(),
      host: {
        navigate: () => {},
        suggestPatch: () => {},
        stageArtifact: () => {},
        spawnSubagent: async () => {
          throw new Error("unused");
        },
      },
    };

    assert.equal(
      (await desk.executeTool(byName("tt_read"), { scope: "status" }, ctx)).status,
      "初稿待改",
    );
    const draftRes = await desk.executeTool(byName("tt_read"), { scope: "draft" }, ctx);
    assert.equal(draftRes.file, "rev-001.md");
    const sourcesRes = await desk.executeTool(byName("tt_read"), { scope: "sources" }, ctx);
    assert.equal(sourcesRes.sources.length, 1);
    const sourceDetail = await desk.executeTool(
      byName("tt_read"),
      { scope: "source", sourceId: "s1" },
      ctx,
    );
    assert.equal(sourceDetail.text, "来源正文");
    assert.equal((await desk.executeTool(byName("tt_search_ledger"), {}, ctx)).ok, true);
    assert.equal(
      (
        await desk.executeTool(
          byName("tt_quality_gate"),
          { scope: "full", text: "# 标题\n\n正文" },
          ctx,
        )
      ).ok,
      true,
    );
    assert.equal(await treeHash(articleDir), before);
  } finally {
    closeAllPooledDbs();
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("Agent 会话闭环：不存在的工具返回错误回执、工具调用折叠进回复并在重启后完整恢复", async () => {
  const { base, workPath, clock, locks } = await fanqieWork();
  try {
    const chapterFile = path.join(workPath, "chapters", "ch-001.md");
    const before = await fs.readFile(chapterFile, "utf8");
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
    const port = {
      async turn(request, _signal, on) {
        requests.push(request);
        const next = turns.shift();
        if (next.text) on({ type: "text_delta", delta: next.text });
        return {
          text: next.text,
          toolCalls: next.toolCalls,
          usage: { input: 100, cachedInput: 50, output: 20 },
          cost: null,
        };
      },
    };
    const limiter = desk.createConcurrencyLimiter({ globalConcurrency: 2, perRunConcurrency: 1 });
    const events = [];
    const target = { mode: "fanqie", path: workPath };
    const sessions = desk.createSessionManager({
      clock,
      store: desk.createConversationStore(path.join(base, "state", "sessions"), clock),
      limiter: () => limiter,
      port: () => port,
      bindingForTier: () => ({
        connection: "c1",
        model: "m1",
        contextWindow: 64000,
        maxTokens: 4096,
      }),
      modeSpec: () => desk.fanqieModule,
      skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
      toolCtx: () => ({
        workspaceRoot: base,
        readonly: false,
        lock: locks,
        clock,
        skillRoots: { builtinDir: path.join(ROOT, "packages/fanqie/skills") },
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
      context: () => desk.DEFAULT_SETTINGS.context,
      preferences: () => "对白少用“说道”",
      readonly: () => false,
      collaborationMode: () => "standard",
      emit: (event) => events.push(event),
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

    // 重启后从持久化文件恢复会话
    const restarted = desk.createSessionManager({
      clock,
      store: desk.createConversationStore(path.join(base, "state", "sessions"), clock),
      limiter: () => limiter,
      port: () => port,
      bindingForTier: () => ({
        connection: "c1",
        model: "m1",
        contextWindow: 64000,
        maxTokens: 4096,
      }),
      modeSpec: () => desk.fanqieModule,
      skillRoots: () => ({ builtinDir: path.join(ROOT, "packages/fanqie/skills") }),
      toolCtx: () => ({ workspaceRoot: base, readonly: false, lock: locks, clock }),
      context: () => desk.DEFAULT_SETTINGS.context,
      preferences: () => "",
      readonly: () => false,
      collaborationMode: () => "standard",
      emit: () => {},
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
    await sessions.dispose();
    await restarted.dispose();
  } finally {
    closeAllPooledDbs();
    await fs.rm(base, { recursive: true, force: true });
  }
});
