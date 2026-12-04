import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";

const ROOT = process.cwd();
const desk = await importBundle("test/support/desktop-entry.ts");

test("V4.0 user-skills 支持自定义 SKILL.md 读写删、派生内置技能并拦截路径穿越与重名冲突", async () => {
  await withTempDir("zz-user-skills-", async (dir) => {
    const builtinDir = path.join(ROOT, "packages", "fanqie", "skills");
    const roots = { builtinDir, userDir: dir };
    const customSkillMd = [
      "---",
      "id: custom-pacing",
      "name: 节奏精校",
      "command: /custom-pacing",
      "mode: fanqie",
      "description: 专攻三章内爽点密度与钩子留存",
      "---",
      "",
      "# 节奏精校流程",
      "优先检查每 800 字内是否有情绪极性反转。",
    ].join("\n");

    const saved = await desk.saveUserSkill(dir, "fanqie", "custom-pacing", customSkillMd);
    assert.equal(saved.id, "custom-pacing");
    assert.equal(saved.source, "user");

    const raw = await desk.readSkillRaw("fanqie", "custom-pacing", roots);
    assert.ok(raw.content.includes("每 800 字内是否有情绪极性反转"));

    const forked = await desk.forkBuiltinSkill(roots, "fanqie", "write-chapter", "my-write-fork");
    assert.equal(forked.id, "my-write-fork");
    assert.equal(forked.source, "user");

    // 重复派生应报 storage.conflict
    await assert.rejects(
      desk.forkBuiltinSkill(roots, "fanqie", "write-chapter", "my-write-fork"),
      (err) => desk.isAppError(err) && err.code === "storage.conflict",
    );

    // 路径穿越应报 input.invalid
    await assert.rejects(
      desk.saveUserSkill(dir, "fanqie", "../escape", customSkillMd),
      (err) => desk.isAppError(err) && err.code === "input.invalid",
    );

    const deleted = await desk.deleteUserSkill(dir, "fanqie", "custom-pacing");
    assert.equal(deleted, true);
    const listed = await desk.listSkills("fanqie", roots);
    assert.equal(
      listed.some((s) => s.id === "custom-pacing"),
      false,
    );
  });
});

test("V4.0 番茄原子工具：plan_stage 暂存规划并经 fanqie.plan.promote 原子晋升，draft_stage 暂存候选稿", async () => {
  await withTempDir("zz-v4-fanqie-stage-", async (dir) => {
    const clock = createFakeClock();
    const fanqieRoot = path.join(dir, "长篇");
    await fs.mkdir(fanqieRoot, { recursive: true });
    const cmdCtx = {
      clock,
      locks: desk.createLockService(clock),
      inside: (p) => path.resolve(p),
      roots: () => ({
        fanqie: fanqieRoot,
        toutiao: path.join(dir, "头条"),
        library: path.join(dir, "拆书库"),
      }),
      skills: {
        builtin: (m) => path.join(ROOT, "packages", m, "skills"),
        userDir: path.join(dir, "state", "skills"),
      },
    };
    const { workPath } = await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.work.create",
        input: { root: fanqieRoot, title: "青崖疑案", premise: "", grade: "standard" },
      },
      cmdCtx,
    );

    const stagedNotices = [];
    const tools = desk.fanqieModule.tools("lead", { mode: "fanqie", path: workPath });
    const toolCtx = {
      workspaceRoot: dir,
      readonly: false,
      lock: cmdCtx.locks,
      clock,
      host: {
        navigate: () => {},
        suggestPatch: () => {},
        stageArtifact: (n) => stagedNotices.push(n),
        notifyWorkspaceChanged: () => {},
        spawnSubagent: async () => {
          throw new Error("unused");
        },
      },
    };

    // 1. plan_stage 暂存全书规划（不直接改正式 plan/）
    const planStageTool = tools.find((t) => t.name === "plan_stage");
    const stagedPlan = await desk.executeTool(
      planStageTool,
      {
        summary: "首卷建档提案",
        card: {
          title: "青崖疑案",
          genre: "悬疑刑侦",
          pace: "steady",
          hook: "古井铜铃",
          sellingPoints: ["古井奇案", "反杀权贵"],
          targetAudience: "男频悬疑推理读者",
          readerPromise: "步步剥茧查明十年前灭门案",
        },
        outlines: [
          {
            position: 1,
            title: "夜雨闻铃",
            synopsis: "沈砚初到青崖县查封井旧案",
            conflict: "衙役阻挠验井",
            hook: "井底传出铜铃轻响",
          },
        ],
      },
      toolCtx,
    );
    assert.equal(stagedPlan.ok, true, JSON.stringify(stagedPlan));
    assert.ok(stagedPlan.proposalId);
    assert.equal(
      stagedNotices.some((n) => n.kind === "plan"),
      true,
    );

    // 正式规划此时仍为空，直到作者确认触发 fanqie.plan.promote
    const beforePlan = await desk.dispatchWorkbenchCommand(
      { command: "fanqie.plan.get", input: { work: workPath } },
      cmdCtx,
    );
    assert.equal(beforePlan.outlines.length, 0);

    await desk.dispatchWorkbenchCommand(
      {
        command: "fanqie.plan.promote",
        input: { work: workPath, proposalId: stagedPlan.proposalId },
      },
      cmdCtx,
    );
    const afterPlan = await desk.dispatchWorkbenchCommand(
      { command: "fanqie.plan.get", input: { work: workPath } },
      cmdCtx,
    );
    assert.equal(afterPlan.outlines.length, 1);
    assert.equal(afterPlan.outlines[0].title, "夜雨闻铃");

    // 2. draft_stage 暂存沙箱候选稿 + quality_gate 机械质检
    const draftStageTool = tools.find((t) => t.name === "draft_stage");
    const body = "夜雨拍打在青石阶上，沈砚提灯推开县衙档案室的木门，尘土混着潮气扑面而来。".repeat(
      35,
    );
    const stagedDraft = await desk.executeTool(
      draftStageTool,
      {
        chapterId: "ch-001",
        title: "第一章 夜雨闻铃",
        body,
        routeIndex: 0,
        routeLabel: "悬疑切入",
      },
      toolCtx,
    );
    assert.equal(stagedDraft.ok, true, JSON.stringify(stagedDraft));
    assert.ok(stagedDraft.candidateId);
    assert.equal(
      stagedNotices.some((n) => n.kind === "candidate"),
      true,
    );

    const gateTool = tools.find((t) => t.name === "quality_gate");
    const gateRes = await desk.executeTool(
      gateTool,
      { scope: "text", text: body.repeat(3) },
      toolCtx,
    );
    assert.equal(gateRes.ok, true, JSON.stringify(gateRes));
    assert.equal(gateRes.passed, true);
  });
});

test("V4.0 头条原子工具：tt_quality_gate 质检返工与 tt_draft_stage 沙箱落盘", async () => {
  await withTempDir("zz-v4-toutiao-tools-", async (dir) => {
    const clock = createFakeClock();
    const toutiaoRoot = path.join(dir, "头条");
    await fs.mkdir(toutiaoRoot, { recursive: true });
    const cmdCtx = {
      clock,
      locks: desk.createLockService(clock),
      inside: (p) => path.resolve(p),
      roots: () => ({
        fanqie: path.join(dir, "长篇"),
        toutiao: toutiaoRoot,
        library: path.join(dir, "拆书库"),
      }),
      skills: {
        builtin: (m) => path.join(ROOT, "packages", m, "skills"),
        userDir: path.join(dir, "state", "skills"),
      },
    };
    const { articleDir } = await desk.dispatchWorkbenchCommand(
      {
        command: "toutiao.article.create",
        input: { root: toutiaoRoot, genre: "短图文", driver: "账本型" },
      },
      cmdCtx,
    );
    await desk.dispatchWorkbenchCommand(
      {
        command: "toutiao.source.register",
        input: {
          articleDir,
          sourceId: "s1",
          kind: "paste",
          content: "社区菜摊更换双面读数电子秤，买菜居民一眼看清克重和单价。",
        },
      },
      cmdCtx,
    );

    const tools = desk.toutiaoModule.tools("lead", { mode: "toutiao", path: articleDir });
    const toolCtx = {
      workspaceRoot: dir,
      readonly: false,
      lock: cmdCtx.locks,
      clock,
      host: {
        navigate: () => {},
        suggestPatch: () => {},
        stageArtifact: () => {},
        notifyWorkspaceChanged: () => {},
        spawnSubagent: async () => {
          throw new Error("unused");
        },
      },
    };

    const qaTool = tools.find((t) => t.name === "tt_quality_gate");
    const badQa = await desk.executeTool(
      qaTool,
      {
        scope: "full",
        text: "# 稳赚不赔的内幕消息来了\n\n我是AI助手，今天教你保本高收益躺赚秘诀。",
      },
      toolCtx,
    );
    assert.equal(badQa.ok, true);
    assert.equal(badQa.qa.passed, false);

    const draftStageTool = tools.find((t) => t.name === "tt_draft_stage");
    const staged = await desk.executeTool(
      draftStageTool,
      {
        title: "小区菜摊换了双面秤，街坊买菜更安心",
        body: "# 小区菜摊换了双面秤，街坊买菜更安心\n\n今天早上去小区门口买菜，发现老周菜摊换了双面读数电子秤，单价和克重面向顾客亮得明明白白。\n\n——AI 到此止步。是否采用、何时发布由你决定。",
      },
      toolCtx,
    );
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.ok(staged.file);
  });
});
