import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { executeTool } from "@zhizhang/core/tool";
import { commands as fanqieCommands, fanqieModule } from "@zhizhang/fanqie";
import { createFanqieMcpServer } from "@zhizhang/fanqie/mcp";
import { dispatchWorkbenchCommand } from "../../../apps/desktop/src/main/commands.js";
import { createFakeClock } from "../../support/clock.mjs";
import { closeAllPooledDbs, withTempDir } from "../../support/fixtures.mjs";
import { createTestCommandContext, createTestToolContext } from "../../support/harness.mjs";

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

test("番茄 10 个正交原子工具：只读零改动、沙箱暂存不碰正式稿、plan_stage 晋升与 10 类提案卡", async () => {
  await withTempDir("zz-fq-tools-", async (base) => {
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
        input: {
          work: workPath,
          chapter: "ch-001",
          base: "",
          body: "林川推开门。雨气扑面而来，铁门在他身后合拢。",
        },
      },
      cmdCtx,
    );
    const candDir = path.join(workPath, "candidates", "ch-001");
    await fs.mkdir(candDir, { recursive: true });
    await fs.writeFile(path.join(candDir, "c1.md"), "# 夜雨\n\n候选正文。");

    const tools = fanqieModule.tools("lead", { mode: "fanqie", path: workPath });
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
    const ctx = createTestToolContext(base, {
      clock,
      lock: cmdCtx.locks,
      sessionId: "conv-v41-src",
      host: {
        navigate: () => {},
        suggestPatch: (p) => patches.push(p),
        stageArtifact: (n) => staged.push(n),
        notifyWorkspaceChanged: () => {},
        spawnSubagent: async () => {
          throw new Error("unused");
        },
      },
    });

    // 只读工具零写盘
    const overviewRes = await executeTool(byName("work_read"), { scope: "overview" }, ctx);
    assert.equal(overviewRes.ok, true);
    assert.equal(overviewRes.lifecyclePulse?.stage, "golden_three");
    assert.equal((await executeTool(byName("chapter_read"), { scope: "list" }, ctx)).ok, true);
    assert.equal(
      (await executeTool(byName("chapter_read"), { scope: "chapter", chapterId: "ch-001" }, ctx))
        .body,
      "林川推开门。雨气扑面而来，铁门在他身后合拢。",
    );
    assert.equal(
      (
        await executeTool(
          byName("chapter_read"),
          { scope: "chapter", chapterId: "../../outside" },
          ctx,
        )
      ).code,
      "input.invalid",
    );
    assert.equal(
      (await executeTool(byName("chapter_read"), { scope: "chapter", chapterId: "ch-404" }, ctx))
        .code,
      "input.not_found",
    );
    assert.equal(
      (await executeTool(byName("bible_query"), { scope: "as_of", position: 1 }, ctx)).ok,
      true,
    );
    assert.equal(
      (await executeTool(byName("bible_query"), { scope: "audit", position: 1 }, ctx)).ok,
      true,
    );
    assert.equal(
      (await executeTool(byName("work_search"), { scope: "chapters", query: "推开门" }, ctx))
        .hits[0].chapterId,
      "ch-001",
    );
    assert.ok(
      (
        await executeTool(
          byName("work_search"),
          { scope: "techniques", query: "中段重复", limit: 4 },
          ctx,
        )
      ).cards.length >= 1,
    );

    const draftCtxRes = await executeTool(
      byName("context_build"),
      { chapterId: "ch-001", purpose: "draft", renderText: true },
      ctx,
    );
    assert.equal(draftCtxRes.ok, true);
    assert.equal(draftCtxRes.route, "opening");
    assert.match(draftCtxRes.suffixText, /opening.md/);
    assert.equal(typeof draftCtxRes.prefixText, "string");

    for (const scope of ["chapter", "seam", "panels", "profile_compare", "audit_refs"]) {
      assert.equal(
        (await executeTool(byName("quality_gate"), { scope, chapterId: "ch-001" }, ctx)).ok,
        true,
      );
    }
    const actGate = await executeTool(
      byName("quality_gate"),
      { scope: "act", startPosition: 1, endPosition: 1 },
      ctx,
    );
    assert.equal(actGate.acceptanceFourQuestions.length, 4);
    assert.equal(
      (await executeTool(byName("quality_gate"), { scope: "act", actId: "missing" }, ctx)).code,
      "input.not_found",
    );

    // 提案工具仅产提案卡且不碰盘
    const mutTool = byName("propose_mutation");
    assert.equal(mutTool.readonly, true);
    assert.equal(mutTool.hostOnly, true);
    assert.equal(
      (await executeTool(mutTool, { kind: "bible.upsert", bibleEntries: [] }, {})).code,
      "input.invalid",
    );

    const voicePropRes = await executeTool(
      mutTool,
      {
        kind: "bible.upsert",
        bibleEntries: [
          {
            entryType: "hot_state",
            asOfChapter: 1,
            storyClock: "雨夜子时",
            freezeFrame: "铁门刚被推开",
            presentCast: ["林川"],
          },
          {
            entryType: "voice_sample",
            chapterId: "ch-001",
            sample: "雨气扑面而来，铁门在他身后合拢。",
          },
          {
            entryType: "knowledge",
            fact: "铁门刷过蓝漆",
            holder: "林川",
            knowledgeLevel: "知情",
            since: 1,
            readerSeen: true,
            provableEvidence: "袖口蓝漆",
          },
        ],
      },
      ctx,
    );
    assert.equal(voicePropRes.proposal.kind, "fanqie.bible");
    assert.equal(
      voicePropRes.proposal.payload.ops.find((o) => o.type === "knowledge.set")?.row?.readerSeen,
      true,
    );
    const voiceOp = voicePropRes.proposal.payload.ops.find((o) => o.type === "style.voice_sample");
    assert.equal(voiceOp.source.chapter, 1);
    assert.ok(voiceOp.source.revision);
    assert.ok(voiceOp.source.context);
    const noVoiceSource = await executeTool(
      mutTool,
      {
        kind: "bible.upsert",
        bibleEntries: [{ entryType: "voice_sample", sample: "雨气扑面而来，铁门在他身后合拢。" }],
      },
      ctx,
    );
    assert.equal(noVoiceSource.code, "input.invalid");

    const settingsPropRes = await executeTool(
      mutTool,
      {
        kind: "work.settings",
        writing: { story: "民俗怪谈", pace: "steady" },
        publishedThrough: "ch-001",
        dailyTargetChars: 4000,
      },
      ctx,
    );
    assert.equal(settingsPropRes.proposal.payload.writing.story, "民俗怪谈");
    assert.equal(settingsPropRes.proposal.kind, "fanqie.work.settings");
    assert.equal(
      (await executeTool(mutTool, { kind: "work.settings", publishedThrough: "第 30 章!!" }, ctx))
        .code,
      "input.invalid",
    );
    assert.equal(
      (
        await executeTool(
          mutTool,
          { kind: "chapter.create", chapterId: "CH-001", chapterTitle: "撞名" },
          ctx,
        )
      ).code,
      "storage.conflict",
    );

    const reviewProp = await executeTool(
      mutTool,
      {
        kind: "chapter.review",
        chapterId: "ch-001",
        reviewVerdict: "pass",
        reviewQuotes: ["引文1", "引文2", "引文3", "引文4"],
      },
      ctx,
    );
    assert.ok(reviewProp.proposal.payload.base);
    assert.equal(
      (await executeTool(mutTool, { kind: "chapter.finalize", chapterId: "ch-001" }, ctx)).proposal
        .payload.base,
      reviewProp.proposal.payload.base,
    );
    assert.ok(
      (
        await executeTool(
          mutTool,
          {
            kind: "chapter.merge",
            sourceChapterIds: ["ch-001", "ch-002"],
            renumberSubsequent: true,
          },
          ctx,
        )
      ).proposal.fields.some((f) => f.label === "后续章节重排"),
    );
    assert.equal(
      (
        await executeTool(
          mutTool,
          { kind: "chapter.create", chapterId: "ch-002", chapterTitle: "暴雨" },
          ctx,
        )
      ).proposal.kind,
      "fanqie.chapter",
    );

    assert.equal(
      (
        await executeTool(
          byName("patch_propose"),
          { chapterId: "ch-001", quote: "不存在的原句", replacement: "新句", rationale: "test" },
          ctx,
        )
      ).code,
      "input.not_found",
    );
    assert.equal(
      (
        await executeTool(
          byName("patch_propose"),
          {
            chapterId: "ch-001",
            quote: "林川推开门。",
            replacement: "林川一把推开木门。",
            rationale: "动作增强",
          },
          ctx,
        )
      ).ok,
      true,
    );
    assert.equal(patches.length, 1);

    assert.equal(await treeHash(workPath), before, "只读与提案工具执行后作品目录应逐字节不变");

    // plan_stage 暂存 + fanqie.plan.promote 晋升
    const stagedPlan = await executeTool(
      byName("plan_stage"),
      {
        summary: "首卷建档提案",
        card: {
          title: "夜航",
          genre: "悬疑刑侦",
          pace: "steady",
          hook: "古井铜铃",
          sellingPoints: ["古井奇案"],
          targetAudience: "男频悬疑",
          readerPromise: "步步剥茧",
        },
        outlines: [
          {
            position: 1,
            title: "夜雨闻铃",
            synopsis: "初到查案",
            conflict: "阻挠",
            hook: "铜铃轻响",
          },
        ],
      },
      ctx,
    );
    assert.ok(stagedPlan.proposalId);
    assert.equal(
      (
        await dispatchWorkbenchCommand(
          { command: "fanqie.plan.get", input: { work: workPath } },
          cmdCtx,
        )
      ).outlines.length,
      0,
    );
    await dispatchWorkbenchCommand(
      {
        command: "fanqie.plan.promote",
        input: {
          work: workPath,
          proposalId: stagedPlan.proposalId,
          revision: stagedPlan.revision,
          baseRevision: stagedPlan.baseRevision,
        },
      },
      cmdCtx,
    );
    assert.equal(
      (
        await dispatchWorkbenchCommand(
          { command: "fanqie.plan.get", input: { work: workPath } },
          cmdCtx,
        )
      ).outlines[0].title,
      "夜雨闻铃",
    );

    // draft_stage 沙箱落盘 + quality_gate 验证
    const officialBefore = await fs.readFile(path.join(workPath, "chapters", "ch-001.md"), "utf8");
    const stale = await executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-001",
        contextId: draftCtxRes.contextId,
        title: "旧包",
        body: "原规划下的素材，不得用于新书卡。".repeat(5),
      },
      ctx,
    );
    assert.equal(stale.code, "storage.conflict");
    const refreshed = await executeTool(
      byName("context_build"),
      { chapterId: "ch-001", purpose: "draft" },
      ctx,
    );
    assert.ok(refreshed.contextId);
    const stagedRes = await executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-001",
        title: "新标题",
        contextId: refreshed.contextId,
        body: "林川推开木门，风灯骤灭，檐角铜铃在雨夜里轻轻摇晃。".repeat(3),
      },
      ctx,
    );
    assert.equal(stagedRes.ok, true);
    const metaJson = JSON.parse(
      await fs.readFile(
        path.join(workPath, "candidates", "ch-001", `${stagedRes.candidateId}.meta.json`),
        "utf8",
      ),
    );
    assert.equal(metaJson.sourceConversationId, "conv-v41-src");

    const trial = await executeTool(
      byName("context_build"),
      {
        chapterId: "ch-002",
        renderText: true,
        previousChapterId: "ch-001",
        previousCandidateId: stagedRes.candidateId,
      },
      ctx,
    );
    assert.equal(trial.route, "continuation");
    assert.match(trial.suffixText, /风灯骤灭/);
    assert.equal(trial.previousSource.candidateId, stagedRes.candidateId);
    const stagedCh2 = await executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-002",
        title: "第二章 雨夜",
        previousSource: trial.previousSource,
        body: "清晨的阳光洒在旧城路面。林川推开门，檐角铜铃在雨夜里轻轻摇晃。".repeat(3),
      },
      ctx,
    );
    assert.equal(stagedCh2.ok, true);
    const trialThree = await executeTool(
      byName("context_build"),
      {
        chapterId: "ch-003",
        renderText: true,
        previousChapterId: "ch-002",
        previousCandidateId: stagedCh2.candidateId,
      },
      ctx,
    );
    assert.match(trialThree.suffixText, /清晨的阳光/);
    assert.match(trialThree.suffixText, /风灯骤灭/);
    assert.equal(trialThree.previousSource.kind, "candidate");
    const invalid = await executeTool(
      byName("draft_stage"),
      {
        chapterId: "ch-002",
        title: "过期",
        body: "旧版本".repeat(30),
        previousSource: { ...trial.previousSource, sourceHash: "stale" },
      },
      ctx,
    );
    assert.equal(invalid.code, "storage.conflict");
    const candSeam = await executeTool(
      byName("quality_gate"),
      { scope: "seam", chapterId: "ch-002", candidateId: stagedCh2.candidateId },
      ctx,
    );
    assert.ok(candSeam.issues.some((i) => i.kind === "weather_opener"));
    assert.equal(
      await fs.readFile(path.join(workPath, "chapters", "ch-001.md"), "utf8"),
      officialBefore,
    );
    assert.ok(staged.some((n) => n.kind === "plan") && staged.some((n) => n.kind === "candidate"));
  });
});

test("只读 Fanqie MCP Server 仅暴露安全只读工具与 zhizhang://work/* 资源", async () => {
  await withTempDir("zz-mcp-", async (tmp) => {
    const workPath = path.join(tmp, "夜航船");
    await fanqieCommands.createWork(workPath, { id: "w-mcp", title: "夜航船", grade: "standard" });
    await fanqieCommands.saveWorkPlan(workPath, {
      outlines: [
        {
          position: 1,
          title: "雾港开锣",
          synopsis: "沈砚登船查账",
          conflict: "账目被篡改",
          hook: "舱底密匣",
        },
      ],
    });
    await fanqieCommands.saveChapter(workPath, {
      chapterId: "ch-001",
      title: "第一章 雾港开锣",
      body: "夜雾漫过码头，沈砚提灯走进货舱，铁匣上的封条已经裂开半寸。",
    });

    const server = createFanqieMcpServer({
      workPath,
      skillRoots: { builtinDir: path.join(process.cwd(), "packages/fanqie/skills") },
    });
    assert.equal(
      await server.handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }),
      null,
    );
    const initRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    assert.equal(initRes?.result?.serverInfo?.name, "zhizhang-fanqie-mcp");

    const toolNames = (
      await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    ).result.tools.map((t) => t.name);
    for (const ro of [
      "work_read",
      "chapter_read",
      "bible_query",
      "work_search",
      "context_build",
      "quality_gate",
    ]) {
      assert.ok(toolNames.includes(ro));
    }
    for (const forbidden of ["draft_stage", "plan_stage", "patch_propose", "propose_mutation"]) {
      assert.equal(toolNames.includes(forbidden), false);
    }

    const searchCall = await server.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "work_search", arguments: { scope: "chapters", query: "铁匣" } },
    });
    assert.ok(searchCall.result.content[0].text.includes("ch-001"));

    const blockedCall = await server.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "propose_mutation", arguments: {} },
    });
    assert.equal(blockedCall.result.isError, true);

    const resList = await server.handleMessage({ jsonrpc: "2.0", id: 5, method: "resources/list" });
    assert.ok(resList.result.resources.some((r) => r.uri === "zhizhang://work/chapters/ch-001"));
    const readCh = await server.handleMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "zhizhang://work/chapters/ch-001" },
    });
    assert.ok(readCh.result.contents[0].text.includes("铁匣上的封条"));

    const badRes = await server.handleMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "zhizhang://work/chapters/../../secret" },
    });
    assert.equal(badRes.error?.code, -32602);
  });
});
