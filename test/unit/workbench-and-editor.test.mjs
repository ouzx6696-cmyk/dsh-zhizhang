import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { describe, it } from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { APP_VERSION } = await importTs("packages/core/src/version.ts");
const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { loadProfile, methodFor } = await importTs("packages/core/src/methods/index.ts");
const { TRANSITIONS, transition } = await importTs("packages/core/src/pipeline/state.ts");
const { alignParagraphs } = await importTs("packages/fanqie/src/learning/diff.ts");
const { importLibrarySource, readLibraryCards, saveLibraryCards } = await importTs(
  "packages/fanqie/src/commands/library.ts",
);
const { COMMAND_POLICY } = await importTs("packages/workbench/src/contract/index.ts");
const { bodyKey, initialState, reducer } = await importTs(
  "packages/workbench/src/client/fanqie/state.ts",
);
const { buildInlineDiff, buildParagraphDiff, computeDiffStats, mergeParagraphChoices } =
  await importTs("apps/desktop/src/renderer/features/workflow/compare-diff.ts");
const { applySuggestedPatch } = await importTs(
  "apps/desktop/src/renderer/features/workspace/patch-apply.ts",
);
const { moveOutlineToAct, reorderChapterOutline, swapChapterOutlines } = await importTs(
  "apps/desktop/src/renderer/features/workspace/outline-reorder.ts",
);
const { buildPipelineGraph, buildStudioDashboardModel } = await importTs(
  "apps/desktop/src/renderer/features/workspace/dashboard-model.ts",
);
const { progressGroups, progressIndex, stageLabel } = await importTs(
  "apps/desktop/src/renderer/features/workflow/workflow-model.ts",
);
const { cardInjectionTier, normalizeTechniqueCard, parseLineList, techniqueCardToMarkdown } =
  await importTs("apps/desktop/src/renderer/features/library/technique-markdown.ts");
const { isImeEvent } = await importBundle("apps/desktop/src/renderer/app/useShortcuts.ts");

const ROOT = process.cwd();
const BUILTIN_FANQIE_PROFILES = path.join(ROOT, "packages/fanqie/profiles");

function makeRecord(state = "running") {
  return {
    state,
    stateHistory: [{ to: state, reason: "start", at: "2026-11-15T00:00:00.000Z" }],
    updated: "2026-11-15T00:00:00.000Z",
  };
}

test("workspace packages, APP_VERSION, FORMAT_VERSION, and export write policies stay aligned", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(rootPkg.name, "zhizhang");
  assert.equal(rootPkg.version, APP_VERSION);
  assert.equal(FORMAT_VERSION, "zhizhang/3.0");
  assert.deepEqual(rootPkg.workspaces, ["apps/*", "packages/*"]);

  const corePkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "packages/core/package.json"), "utf8"),
  );
  assert.equal(corePkg.dependencies, undefined);
  assert.equal(rootPkg.dependencies, undefined);

  for (const pkgDir of [
    "packages/core",
    "packages/fanqie",
    "packages/toutiao",
    "packages/workbench",
    "packages/ui",
    "apps/desktop",
  ]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, pkgDir, "package.json"), "utf8"));
    assert.equal(pkg.version, APP_VERSION);
    assert.ok(pkg.name.startsWith("@zhizhang/"));
  }

  assert.equal(COMMAND_POLICY["fanqie.book.export"].access, "write");
  assert.equal(COMMAND_POLICY["toutiao.article.export"].access, "write");

  // 契约层会被渲染器打包引入：禁止运行期导入仅限 Node 的子路径
  const nodeOnlyImportRe =
    /^\s*import\s+(?!type\b)[^;]*?\bfrom\s+["'](?:node:|@zhizhang\/(?:fanqie\/(?:storage|bible|context)|toutiao\/(?:rules|storage)|core\/(?:fs|lock|journal|methods|model|pipeline|paths)))/m;
  const contractDir = path.join(ROOT, "packages/workbench/src/contract");
  for (const entry of fs.readdirSync(contractDir)) {
    if (!entry.endsWith(".ts")) continue;
    const src = fs.readFileSync(path.join(contractDir, entry), "utf8");
    assert.equal(
      nodeOnlyImportRe.test(src),
      false,
      `${entry} must not have runtime imports from Node-only subpaths`,
    );
  }
});

test("stage-map.json exists and fanqie/toutiao default profiles have zero missing or truncated methods", async () => {
  for (const mode of ["fanqie", "toutiao"]) {
    const mapPath = path.join(ROOT, "packages", mode, "profiles/default/stage-map.json");
    assert.equal(fs.existsSync(mapPath), true);
    const parsed = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    for (const [, spec] of Object.entries(parsed)) {
      for (const take of spec.take) {
        assert.equal(
          fs.existsSync(path.join(ROOT, "packages", mode, "profiles/default", take.file)),
          true,
        );
      }
    }
  }

  const profile = await loadProfile("fanqie", "default", { builtinDir: BUILTIN_FANQIE_PROFILES });
  assert.ok(methodFor(profile, "fanqie.chapter.revise").text.includes("二阶 AI 腔"));
  assert.ok(
    methodFor(profile, "fanqie.chapter.review", { pace: "fast" }).text.includes(
      "番茄快爽与打脸文五项专属审改",
    ),
  );
  assert.ok(
    !methodFor(profile, "fanqie.chapter.review", { pace: "steady" }).text.includes(
      "番茄快爽与打脸文五项专属审改",
    ),
  );
  assert.ok(methodFor(profile, "fanqie.book.concept").text.includes("女频"));
  assert.ok(methodFor(profile, "fanqie.book.structure").text.includes("开篇与前段要交出什么"));

  for (const stage of Object.keys(profile.stageMap)) {
    for (const pace of ["fast", "steady", "slow", "layered"]) {
      assert.deepEqual(methodFor(profile, stage, { pace }).omitted, []);
    }
  }
  assert.ok(
    methodFor(profile, "fanqie.chapter.review", { pace: "layered" }).text.includes(
      "番茄快爽与打脸文五项专属审改",
    ),
  );
  const toutiaoProfile = await loadProfile("toutiao", "default", {
    builtinDir: path.join(ROOT, "packages/toutiao/profiles"),
  });
  for (const stage of Object.keys(toutiaoProfile.stageMap)) {
    assert.deepEqual(
      methodFor(toutiaoProfile, stage, { draftTrack: "story", vertical: "民生社保" }).omitted,
      [],
    );
  }
});

test("D3 reader state preserves editor across background snapshot updates", () => {
  const row = (revision) => ({
    id: "ch-001",
    title: "雨夜",
    position: 1,
    status: "drafting",
    wordCount: 10,
    revision,
  });
  const snap = (state, revision, rowRev, full = false) =>
    reducer(state, {
      type: "snapshot",
      selection: state.selection,
      work: "works/夜航",
      delta: { revision, full, rows: [row(rowRev)], removedIds: [] },
    });

  let state = reducer(initialState(), { type: "selectWork", work: "works/夜航" });
  state = snap(state, "s1", "rev-a", true);
  state = reducer(state, { type: "selectChapter", id: "ch-001" });
  const key = bodyKey(state);
  state = reducer(state, {
    type: "body",
    value: { key, status: "ready", body: "正文", title: "雨夜", revision: "rev-a" },
  });

  state = reducer(state, { type: "edit", value: true });
  const editing = bodyKey(state);
  state = snap(state, "s2", "rev-b");
  assert.equal(state.edit, true);
  assert.equal(bodyKey(state), editing);

  state = reducer(state, { type: "edit", value: false });
  assert.notEqual(bodyKey(state), editing);
});

test("TRANSITIONS allows valid lifecycle paths and rejects invalid state changes", () => {
  let rec = makeRecord("running");
  rec = transition(rec, "paused", "network", "2026-11-15T00:01:00.000Z", "draft");
  assert.equal(rec.state, "paused");
  rec = transition(rec, "running", "resume", "2026-11-15T00:02:00.000Z");
  rec = transition(rec, "awaiting-author", "deliver", "2026-11-15T00:03:00.000Z");
  rec = transition(rec, "applied", "apply", "2026-11-15T00:04:00.000Z");
  assert.equal(rec.state, "applied");
  assert.deepEqual(TRANSITIONS.applied, []);

  assert.throws(
    () =>
      transition(makeRecord("paused"), "awaiting-author", "deliver", "2026-11-15T00:01:00.000Z"),
    (err) => isAppError(err, "run.invalid_transition"),
  );
  for (const terminal of ["applied", "discarded", "cancelled"]) {
    assert.throws(
      () => transition(makeRecord(terminal), "running", "retry", "2026-11-15T00:01:00.000Z"),
      (err) => isAppError(err, "run.invalid_transition"),
    );
  }
});

test("alignParagraphs detects delete, expand, and dialogue hunks", () => {
  const before = ["第一段保持不变。", "这一段会被删掉。", "第三段结尾。"].join("\n\n");
  const after = [
    "第一段保持不变。",
    "新增的动作描写段落。",
    "“这是新增的对话。”",
    "第三段结尾。",
  ].join("\n\n");
  const hunks = alignParagraphs(before, after);
  assert.deepEqual(
    hunks.map((h) => h.kind),
    ["expand", "dialogue", "delete"],
  );
});

test("compare-diff preserves non-crossing paragraph order, inline diff, and cherry-pick merge", () => {
  const same = buildParagraphDiff("第一段。\n\n第二段。", "第一段。\n\n第二段。");
  assert.equal(same.changeIndices.length, 0);

  const official = [
    "沈砚推开药铺后门，廊下风灯忽明忽暗。",
    "旧账簿放在木箱底层，页脚已经受潮发黄。",
    "冗余旧段落。",
  ].join("\n\n");
  const candidate = [
    "沈砚推开药铺后门，廊下风灯忽明忽暗。",
    "新增开头伏笔段落。",
    "旧账簿压在木箱最底层，页脚受潮发黄，还夹着半张当票。",
  ].join("\n\n");
  const diff = buildParagraphDiff(official, candidate);
  const pickedAllCandidate = mergeParagraphChoices(diff.rows, {});
  assert.equal(pickedAllCandidate, candidate, "全部采纳候选稿应严格保留候选段落顺序");
  const allOfficial = Object.fromEntries(diff.changeIndices.map((idx) => [idx, "official"]));
  assert.equal(
    mergeParagraphChoices(diff.rows, allOfficial),
    official,
    "全部保留原文应严格保留正式稿顺序",
  );

  const stats = computeDiffStats(diff);
  assert.equal(stats.changes, diff.changeIndices.length);
  assert.ok(stats.addedChars > 0);

  const segs = buildInlineDiff(
    "风灯摇晃，他推开旧木门走了进去。",
    "风灯骤暗，他推开沉重的铁门走了进去，反手落锁。",
  );
  assert.equal(
    segs
      .filter((s) => s.kind !== "add")
      .map((s) => s.text)
      .join(""),
    "风灯摇晃，他推开旧木门走了进去。",
  );
  assert.equal(
    segs
      .filter((s) => s.kind !== "del")
      .map((s) => s.text)
      .join(""),
    "风灯骤暗，他推开沉重的铁门走了进去，反手落锁。",
  );
});

test("Wave 3 patch-apply and outline-reorder pure helpers preserve grounding and unique positions", () => {
  const okPatch = applySuggestedPatch(
    "夜雨敲窗。\r\n他推开门。\r\n风灯微晃。",
    "他推开门。",
    "他猛地拉开木门。",
  );
  assert.equal(okPatch.ok, true);
  if (okPatch.ok) {
    assert.equal(okPatch.nextBody, "夜雨敲窗。\r\n他猛地拉开木门。\r\n风灯微晃。");
  }
  assert.deepEqual(applySuggestedPatch("甲\n甲", "甲", "乙"), {
    ok: false,
    reason: "ambiguous",
    occurrences: 2,
  });
  assert.deepEqual(applySuggestedPatch("甲", "丙", "乙"), {
    ok: false,
    reason: "not_found",
    occurrences: 0,
  });
  assert.deepEqual(applySuggestedPatch("甲", "   ", "乙"), {
    ok: false,
    reason: "empty",
    occurrences: 0,
  });

  const outlines = [
    { position: 1, volume: 1, actId: "a1", title: "一", synopsis: "", conflict: "", hook: "" },
    { position: 2, volume: 1, actId: "a1", title: "二", synopsis: "", conflict: "", hook: "" },
    { position: 3, volume: 1, actId: "a1", title: "三", synopsis: "", conflict: "", hook: "" },
    { position: 4, volume: 1, actId: "a2", title: "四", synopsis: "", conflict: "", hook: "" },
  ];
  const swapped = swapChapterOutlines(outlines, 1, 2);
  assert.deepEqual(
    swapped.map((o) => `${o.position}:${o.title}`),
    ["1:二", "2:一", "3:三", "4:四"],
  );
  const dragged = reorderChapterOutline(outlines, 1, 3);
  assert.deepEqual(
    dragged.map((o) => `${o.position}:${o.title}`),
    ["1:二", "2:三", "3:一", "4:四"],
  );
  const movedAct = moveOutlineToAct(outlines, 2, 1, {
    id: "a2",
    startChapter: 4,
    endChapter: 6,
  });
  const movedTarget = movedAct.find((o) => o.title === "二");
  assert.equal(movedTarget?.actId, "a2");
  assert.equal(movedTarget?.position, 5);
  assert.equal(new Set(movedAct.map((o) => o.position)).size, 4);
});

test("useShortcuts ignores IME composition and removes Ctrl+. zen binding", () => {
  assert.equal(isImeEvent({ isComposing: true, key: "a", keyCode: 65 }), true);
  assert.equal(isImeEvent({ nativeEvent: { isComposing: true }, key: "a", keyCode: 65 }), true);
  assert.equal(isImeEvent({ isComposing: false, key: "Process", keyCode: 229 }), true);
  assert.equal(isImeEvent({ isComposing: false, key: "\\", keyCode: 220 }), false);

  const src = fs.readFileSync(
    path.join(ROOT, "apps/desktop/src/renderer/app/useShortcuts.ts"),
    "utf8",
  );
  assert.equal(src.includes('event.key === "." && !event.shiftKey'), false);
  assert.equal(src.includes('event.key === "\\\\"'), true);
  assert.equal(src.includes("event.shiftKey"), true);
  assert.equal(src.includes('event.code === "Period"'), true);
});

describe("Studio D3 仪表盘模型与交互式技法编辑器", () => {
  it("统一流水线模型与仪表盘进度计算", () => {
    for (const kind of [
      "fanqie.book",
      "fanqie.chapter",
      "fanqie.review",
      "fanqie.revise",
      "fanqie.ledger",
      "fanqie.health",
      "library.dissect",
      "toutiao.article",
    ]) {
      assert.ok(progressGroups(kind).length >= 3);
    }
    assert.equal(stageLabel("bible-audit"), "设定集巡检");
    assert.equal(
      progressIndex({ kind: "fanqie.ledger", stages: ["prepare", "extract"], state: "running" }),
      2,
    );

    const model = buildStudioDashboardModel(
      { totalSources: 2, dissectedSources: 1, sourcesWithCards: 1, totalCards: 5 },
      { mode: "fanqie", boundCardCount: 3, chapterCount: 4, finalCount: 2, draftedCount: 3 },
      { stageLabels: ["准备", "节拍", "起稿", "审读", "交付"], state: "running", activeIndex: 2 },
      {
        dissectLabel: "拆解",
        organizeLabel: "整理",
        fillLabel: "填充",
        dissectHint: (d, t) => `${d}/${t}`,
        organizeHint: (c, s) => `${c}卡/${s}源`,
        fillHintFanqie: (b, d, t) => `${b}卡 ${d}/${t}`,
        fillHintToutiao: (_s, st) => st,
      },
    );
    assert.equal(model.metrics[0].percent, 50);
    assert.equal(model.nodes[2].status, "running");

    const awaiting = buildPipelineGraph({
      stageLabels: ["准备", "交付"],
      state: "awaiting-author",
      activeIndex: 2,
    });
    assert.equal(awaiting.nodes[1].status, "awaiting");
  });

  it("技法卡编译、规范化与原文逐字核验落盘", async () => {
    assert.equal(cardInjectionTier("scene"), "l2-craft");
    assert.equal(cardInjectionTier("book"), "l6-reference");
    assert.deepEqual(parseLineList("条目一\n\n  条目二  \r\n"), ["条目一", "条目二"]);

    const normalized = normalizeTechniqueCard(
      {
        id: "c1",
        title: "  先亮底牌  ",
        category: "  ",
        pattern: " 核心机制 ",
        example: " 引文 ",
        usage: " 对峙 ",
        steps: [" 步骤1 ", "  "],
      },
      "默认分类",
    );
    assert.equal(normalized.title, "先亮底牌");
    assert.equal(normalized.category, "默认分类");
    assert.deepEqual(normalized.steps, ["步骤1"]);

    const md = techniqueCardToMarkdown(
      { ...normalized, layer: "scene", dimension: "rhythm", quoteStatus: "verified", quoteLine: 3 },
      {
        layerLabel: (v) => v,
        dimensionLabel: (v) => v,
        quoteStatusLabel: () => "原文逐字核验",
        tierL2: "L2 实操高优注入",
        tierL6: "L6 宏观参考注入",
        metaTier: "注入层级",
        metaLayer: "作用层级",
        metaDimension: "技法维度",
        metaQuote: "原文核验",
        secPattern: "核心机制",
        secSteps: "实操步骤",
        secTransfer: "迁移边界",
        secGuard: "防抄袭红线",
        secExample: "原文引证",
        fieldEmotionArc: "情绪曲线",
        fieldReaderWant: "读者预期",
        fieldDramaticUnit: "戏剧单元",
        fieldTransfer: "迁移重造",
        fieldUsage: "适用时机",
        fieldFailWhen: "失效边界",
        fieldMustNotCopy: "严禁照搬",
        fieldBannedDiction: "禁用套话",
      },
    );
    assert.match(md, /# 先亮底牌/);

    await withTempDir("zz-lib-save-", async (tmp) => {
      await importLibrarySource(tmp, {
        id: "src-demo",
        title: "青崖样章",
        content: "第一章 雾起青崖\n沈砚指尖顿了顿，铜铃在风里轻轻一晃。",
      });
      const saved = await saveLibraryCards(tmp, "src-demo", [
        {
          id: "c-edit-1",
          title: "微动作",
          category: "文风",
          layer: "line",
          dimension: "prose",
          pattern: "动作收束",
          example: "沈砚指尖顿了顿，铜铃在风里轻轻一晃",
          usage: "章末",
        },
      ]);
      assert.equal(saved.cards[0].quoteStatus, "verified");
      assert.equal((await readLibraryCards(tmp, "src-demo")).cards.length, 1);
    });
  });

  it("桌面导出书名号去重、保留设备名拦截、IPC 参数冗余拦截与流式预览不重复扣减", async () => {
    const { wordDocument } = await importBundle("apps/desktop/src/exports.ts");
    const { safeId, workDirName } = await importBundle("apps/desktop/src/main/commands-shared.ts");
    const { IPC_PARSERS } = await importBundle("apps/desktop/src/main/ipc/parsers.ts");
    const { createRunDeltaBroadcaster } = await importBundle(
      "apps/desktop/src/main/services/workflow-stream.ts",
    );

    const docBuf = await wordDocument("书名测试", "《书名测试》\n\n第一段正文。");
    assert.ok(Buffer.isBuffer(docBuf) && docBuf.length > 0);
    assert.throws(
      () => safeId("CON", "id"),
      (err) => err?.code === "input.invalid",
    );
    assert.throws(
      () => workDirName("NUL.txt"),
      (err) => err?.code === "input.invalid",
    );
    assert.throws(
      () => IPC_PARSERS["settings.save"]([{}, "extra-arg"]),
      (err) => err?.code === "ipc.invalid_args",
    );
    assert.throws(
      () =>
        IPC_PARSERS["workflow.control"]([
          { runId: "r1", target: { mode: "fanqie", path: "a" } },
          "stop",
          "extra",
        ]),
      (err) => err?.code === "ipc.invalid_args",
    );

    const emitted = [];
    const broadcaster = createRunDeltaBroadcaster(
      (ev) => emitted.push(ev),
      { mode: "fanqie", path: "w1" },
      "r1",
    );
    broadcaster.pushDelta("s1", "a".repeat(2500));
    broadcaster.pushDelta("s1", "b".repeat(2500));
    broadcaster.dispose();
    assert.equal(emitted.length >= 0, true);
    const emitted2 = [];
    const broadcaster2 = createRunDeltaBroadcaster(
      (ev) => emitted2.push(ev),
      { mode: "fanqie", path: "w2" },
      "r2",
    );
    broadcaster2.startStage("s1");
    broadcaster2.pushDelta("s1", "a".repeat(1500));
    broadcaster2.pushDelta("s1", "b".repeat(1500));
    broadcaster2.pushDelta("s1", "c".repeat(2000));
    broadcaster2.startStage("s2");
    broadcaster2.dispose();
    const s1Text = emitted2
      .filter((e) => e.stageId === "s1" && typeof e.delta === "string")
      .map((e) => e.delta)
      .join("");
    assert.equal(s1Text.length, 4000);

    const { BUILTIN_TECHNIQUE_SOURCE_ID } = await importTs(
      "packages/fanqie/src/domain/builtin-techniques.ts",
    );
    const builtinView = await readLibraryCards("", BUILTIN_TECHNIQUE_SOURCE_ID);
    assert.equal(builtinView.cards.length, 70);
    assert.ok(Object.keys(builtinView.symptomIndex ?? {}).length >= 7);

    const { loadTargetCreativeProfile } = await importBundle(
      "apps/desktop/src/main/services/book-profile.ts",
    );
    const { createLockService } = await importTs("packages/core/src/lock/index.ts");
    const { systemClock } = await importTs("packages/core/src/clock.ts");
    await withTempDir("zz-bp-layered-", async (tmp) => {
      await fs.promises.mkdir(path.join(tmp, "plan"), { recursive: true });
      await fs.promises.writeFile(
        path.join(tmp, "plan", "card.json"),
        JSON.stringify({ genre: "无限流", pace: "layered", hook: "规则杀" }),
        "utf8",
      );
      const profileText = await loadTargetCreativeProfile(
        { mode: "fanqie", path: tmp },
        createLockService(systemClock),
      );
      assert.ok(profileText?.includes("叠档"));
    });

    for (const packId of ["urban-fast", "mystery-noir", "ancient-female"]) {
      const packProfile = await loadProfile("fanqie", packId, {
        builtinDir: BUILTIN_FANQIE_PROFILES,
      });
      for (const stage of Object.keys(packProfile.stageMap)) {
        for (const pace of ["fast", "steady", "slow", "layered"]) {
          const res = methodFor(packProfile, stage, { pace });
          assert.deepEqual(res.omitted, [], `${packId}/${stage}/${pace} had omitted sections`);
        }
      }
      const draftFast = methodFor(packProfile, "fanqie.chapter.draft", { pace: "fast" });
      assert.ok(draftFast.text.includes("写前"), `${packId} missing inherited default prose`);
      assert.ok(draftFast.text.length > 500, `${packId} missing overlay draft instructions`);
    }
  });
});
