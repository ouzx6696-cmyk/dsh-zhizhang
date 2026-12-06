import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { describe, it } from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { APP_VERSION } = await importTs("packages/core/src/version.ts");
const { fanqieSubagentConfigs, fanqieTools } = await importTs("packages/fanqie/src/index.ts");
const { toutiaoSubagentConfigs, toutiaoTools } = await importTs("packages/toutiao/src/index.ts");
const { listSkills, listStylePacks, loadSkill, readSkillReference } = await importTs(
  "packages/core/src/skills/index.ts",
);
const { alignParagraphs } = await importTs("packages/fanqie/src/learning/diff.ts");
const { importLibrarySource, readLibraryCards, saveLibraryCards } = await importTs(
  "packages/fanqie/src/commands/library.ts",
);
const { COMMAND_POLICY, parseCommandInput } = await importTs(
  "packages/workbench/src/contract/index.ts",
);
const { idField } = await importTs("packages/workbench/src/contract/spec.ts");
const { bodyKey, initialState, reducer } = await importBundle(
  "apps/desktop/src/renderer/features/writing/fanqie-state.ts",
);
const { buildInlineDiff, buildParagraphDiff, computeDiffStats, mergeParagraphChoices } =
  await importTs("apps/desktop/src/renderer/features/canvas/compare-diff.ts");
const { applySuggestedPatch } = await importTs(
  "apps/desktop/src/renderer/features/workspace/patch-apply.ts",
);
const { moveOutlineToAct, reorderChapterOutline, swapChapterOutlines } = await importTs(
  "apps/desktop/src/renderer/features/workspace/outline-reorder.ts",
);
const { cardInjectionTier, normalizeTechniqueCard, parseLineList, techniqueCardToMarkdown } =
  await importTs("apps/desktop/src/renderer/features/library/technique-markdown.ts");
const { isImeEvent } = await importBundle("apps/desktop/src/renderer/app/useShortcuts.ts");

const ROOT = process.cwd();
const BUILTIN_FANQIE_SKILLS = path.join(ROOT, "packages/fanqie/skills");
const BUILTIN_TOUTIAO_SKILLS = path.join(ROOT, "packages/toutiao/skills");

test("workspace packages, APP_VERSION, FORMAT_VERSION, and export write policies stay aligned", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(rootPkg.name, "zhizhang");
  assert.equal(rootPkg.version, APP_VERSION);
  assert.equal(FORMAT_VERSION, "zhizhang/5.0");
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

  assert.equal(COMMAND_POLICY["fanqie.chapter.review"].access, "write");
  assert.equal(COMMAND_POLICY["fanqie.chapter.review"].refresh, "chapter");
  assert.equal(COMMAND_POLICY["fanqie.chapter.finalize"].access, "write");

  // idField 禁止路径穿越、路径分隔符与控制字符
  assert.equal(idField("ch-001", "id"), "ch-001");
  for (const bad of ["..", ".", "a/b", "a\\b", "x:y", "bad\u0000id", "   "]) {
    assert.throws(() => idField(bad, "id"), /无效的资源标识/);
  }
  assert.throws(
    () => parseCommandInput("fanqie.chapter.get", { work: "/tmp", chapter: "../escape" }),
    /无效的资源标识/,
  );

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

test("builtin fanqie and toutiao SKILL.md packs validate cleanly with style overlays and Level-3 references", async () => {
  const fanqieRoots = { builtinDir: BUILTIN_FANQIE_SKILLS };
  const toutiaoRoots = { builtinDir: BUILTIN_TOUTIAO_SKILLS };
  const fanqieSkills = await listSkills("fanqie", fanqieRoots);
  const toutiaoSkills = await listSkills("toutiao", toutiaoRoots);
  assert.ok(fanqieSkills.length >= 8);
  assert.ok(toutiaoSkills.length >= 4);

  for (const skill of fanqieSkills) {
    const loaded = await loadSkill("fanqie", skill.id, fanqieRoots);
    assert.ok(loaded.body.length > 50, `${skill.id} body should be non-empty`);
    for (const ref of loaded.references) {
      const content = await readSkillReference("fanqie", skill.id, ref, fanqieRoots);
      assert.ok(content.text.length > 20, `${skill.id}/references/${ref} should be non-empty`);
    }
  }
  for (const skill of toutiaoSkills) {
    const loaded = await loadSkill("toutiao", skill.id, toutiaoRoots);
    assert.ok(loaded.body.length > 50);
  }

  const packs = await listStylePacks("fanqie", fanqieRoots);
  const packIds = packs.map((p) => p.id);
  for (const expected of ["urban-fast", "mystery-noir", "ancient-female"]) {
    assert.ok(packIds.includes(expected), `missing style pack ${expected}`);
    const overlaid = await loadSkill("fanqie", "write-chapter", fanqieRoots, {
      stylePack: expected,
    });
    assert.equal(overlaid.appliedStyle, expected, `${expected} appliedStyle missing`);
    assert.ok(overlaid.body.includes("当前生效垂直风格包"), `${expected} overlay missing`);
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

describe("V4.0 技法编辑器、安全导出与 IPC 契约校验", () => {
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

  it("桌面导出书名号去重、保留设备名拦截、V4.0 IPC 契约（无 workflow.*）与内置 70 技法库", async () => {
    const { wordDocument } = await importBundle("apps/desktop/src/exports.ts");
    const { safeId, workDirName } = await importBundle("apps/desktop/src/main/commands-shared.ts");
    const { IPC_PARSERS } = await importBundle("apps/desktop/src/main/ipc/parsers.ts");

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
    assert.equal("workflow.start" in IPC_PARSERS, false);
    assert.equal("workflow.control" in IPC_PARSERS, false);
    assert.ok(typeof IPC_PARSERS["session.steer"] === "function");
    assert.ok(typeof IPC_PARSERS["session.fork"] === "function");
    assert.throws(
      () =>
        IPC_PARSERS["session.steer"]([{ mode: "fanqie", path: "a" }, { text: "纠偏" }, "extra"]),
      (err) => err?.code === "ipc.invalid_args",
    );
    assert.throws(
      () => IPC_PARSERS["session.steer"]([{ mode: "fanqie", path: "a" }, "   "]),
      (err) => err?.code === "input.invalid",
    );

    const { BUILTIN_TECHNIQUE_SOURCE_ID } = await importTs(
      "packages/fanqie/src/domain/builtin-techniques.ts",
    );
    const builtinView = await readLibraryCards("", BUILTIN_TECHNIQUE_SOURCE_ID);
    assert.equal(builtinView.cards.length, 70);
    assert.ok(Object.keys(builtinView.symptomIndex ?? {}).length >= 7);
  });

  it("契约防漂移：全仓 SKILL.md 与 references/*.md 引用的工具、kind 与 scope 均真实存在", async () => {
    const allowedMutationKinds = new Set([
      "bible.upsert",
      "outline.upsert",
      "chapter.create",
      "work.settings",
      "plan.promote",
      "chapter.review",
      "chapter.finalize",
      "chapter.merge",
      "library.bind",
      "library.save",
    ]);
    const allowedTtMutationKinds = new Set([
      "source.register",
      "article.transition",
      "article.deliver",
    ]);
    const allowedWorkReadScopes = new Set(["overview", "plan", "learning", "library", "health"]);
    const allowedChapterReadScopes = new Set(["list", "chapter", "candidates", "candidate"]);
    const allowedQualityGateScopes = new Set([
      "text",
      "chapter",
      "range",
      "export",
      "seam",
      "panels",
      "profile_compare",
      "audit_refs",
      "act",
    ]);
    const forbiddenLegacyNames = [
      "candidate_stage",
      "fanqie_start_book",
      "fanqie_start_ledger",
      "fanqie_start_outline",
      "fanqie_bible_view",
      "tt_evidence_check",
    ];
    const collectMd = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectMd(full));
        else if (entry.name.endsWith(".md")) out.push(full);
      }
      return out;
    };
    const allMd = [
      ...collectMd(path.join(ROOT, "packages/fanqie/skills")),
      ...collectMd(path.join(ROOT, "packages/toutiao/skills")),
    ];
    assert.ok(allMd.length >= 70);
    for (const file of allMd) {
      const text = fs.readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      for (const legacy of forbiddenLegacyNames) {
        assert.equal(text.includes(legacy), false, `${rel} 仍包含已废弃名称 ${legacy}`);
      }
      for (const m of text.matchAll(/(?<!tt_)propose_mutation\([^)]*kind:\s*"([^"]+)"/g)) {
        assert.ok(allowedMutationKinds.has(m[1]), `${rel} 引用不存在的 mutation kind: ${m[1]}`);
      }
      for (const m of text.matchAll(/tt_propose_mutation\([^)]*kind:\s*"([^"]+)"/g)) {
        assert.ok(
          allowedTtMutationKinds.has(m[1]),
          `${rel} 引用不存在的 tt_propose_mutation kind: ${m[1]}`,
        );
      }
      for (const m of text.matchAll(/work_read\([^)]*scope:\s*"([^"]+)"/g)) {
        assert.ok(allowedWorkReadScopes.has(m[1]), `${rel} 引用不存在的 work_read scope: ${m[1]}`);
      }
      for (const m of text.matchAll(/chapter_read\([^)]*scope:\s*"([^"]+)"/g)) {
        assert.ok(
          allowedChapterReadScopes.has(m[1]),
          `${rel} 引用不存在的 chapter_read scope: ${m[1]}`,
        );
      }
      for (const m of text.matchAll(/(?<!tt_)quality_gate\([^)]*scope:\s*"([^"]+)"/g)) {
        assert.ok(
          allowedQualityGateScopes.has(m[1]),
          `${rel} 引用不存在的 quality_gate scope: ${m[1]}`,
        );
      }
    }
  });

  it("子代理工具白名单均来自已注册工具且严禁递归调用 subagent_run", () => {
    const universal = new Set(["skill_load", "subagent_run", "canvas_focus", "session_checkpoint"]);
    const fanqieRegistered = new Set([
      ...fanqieTools("lead", { mode: "fanqie", path: "dummy" }).map((t) => t.name),
      ...universal,
    ]);
    for (const [kind, cfg] of Object.entries(fanqieSubagentConfigs())) {
      assert.equal(
        cfg.allowedTools.includes("subagent_run"),
        false,
        `fanqie/${kind} 禁止 subagent_run`,
      );
      for (const toolName of cfg.allowedTools) {
        assert.ok(fanqieRegistered.has(toolName), `fanqie/${kind} 引用未知工具 ${toolName}`);
      }
    }

    const toutiaoRegistered = new Set([
      ...toutiaoTools("lead", { mode: "toutiao", path: "dummy" }).map((t) => t.name),
      ...universal,
    ]);
    for (const [kind, cfg] of Object.entries(toutiaoSubagentConfigs())) {
      assert.equal(
        cfg.allowedTools.includes("subagent_run"),
        false,
        `toutiao/${kind} 禁止 subagent_run`,
      );
      for (const toolName of cfg.allowedTools) {
        assert.ok(toutiaoRegistered.has(toolName), `toutiao/${kind} 引用未知工具 ${toolName}`);
      }
    }
  });
});
