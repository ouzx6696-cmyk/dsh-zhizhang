import assert from "node:assert/strict";
import test from "node:test";
import { applyProposal } from "../../../apps/desktop/src/renderer/features/agent/proposal-apply.js";
import { normalizePathCompareKey } from "../../../apps/desktop/src/shared/roles.js";
import {
  buildCitationIndex,
  extractCitation,
} from "../../../apps/desktop/src/renderer/features/agent/citation.js";
import { isImeEvent } from "../../../apps/desktop/src/renderer/app/useShortcuts.js";
import {
  buildInlineDiff,
  buildParagraphDiff,
  computeDiffStats,
  mergeParagraphChoices,
} from "../../../apps/desktop/src/renderer/features/canvas/compare-diff.js";
import {
  cardInjectionTier,
  normalizeTechniqueCard,
  parseLineList,
  techniqueCardToMarkdown,
} from "../../../apps/desktop/src/renderer/features/library/technique-markdown.js";
import {
  moveOutlineToAct,
  reorderChapterOutline,
  swapChapterOutlines,
} from "../../../apps/desktop/src/renderer/features/workspace/outline-reorder.js";
import { applySuggestedPatch } from "../../../apps/desktop/src/renderer/features/workspace/patch-apply.js";
import {
  bodyKey,
  initialState,
  reducer,
} from "../../../apps/desktop/src/renderer/features/writing/fanqie-state.js";
import {
  chapterDraftKey,
  recoveries,
  releaseRecovered,
} from "../../../apps/desktop/src/renderer/features/writing/editor/drafts.js";
import { isEditorPending } from "../../../apps/desktop/src/renderer/features/writing/guard.js";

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
  const recheck = (revision, recheckKey, startingRevision = "rev-a") =>
    reducer(state, {
      type: "snapshot",
      selection: state.selection,
      work: state.work,
      recheck: { key: recheckKey, revision: startingRevision },
      delta: { revision: "next", full: true, rows: [row(revision)], removedIds: [] },
    });
  assert.equal(recheck("rev-a", editing).chapter, state.chapter);
  assert.equal(recheck("rev-b", "stale").chapter, state.chapter);
  assert.equal(recheck("rev-b", editing, "stale").chapter, state.chapter);
  assert.equal(recheck("rev-b", editing).chapter.status, "idle");
  state = snap(state, "s2", "rev-b");
  assert.equal(state.edit, true);
  assert.equal(bodyKey(state), editing);

  state = reducer(state, { type: "edit", value: false });
  assert.notEqual(bodyKey(state), editing);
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
  assert.equal(mergeParagraphChoices(diff.rows, {}), candidate);
  const allOfficial = Object.fromEntries(diff.changeIndices.map((idx) => [idx, "official"]));
  assert.equal(mergeParagraphChoices(diff.rows, allOfficial), official);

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

test("patch-apply and outline-reorder pure helpers preserve grounding and unique positions", () => {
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
  assert.deepEqual(
    swapChapterOutlines(outlines, 1, 2).map((o) => `${o.position}:${o.title}`),
    ["1:二", "2:一", "3:三", "4:四"],
  );
  assert.deepEqual(
    reorderChapterOutline(outlines, 1, 3).map((o) => `${o.position}:${o.title}`),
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

test("useShortcuts ignores IME composition", () => {
  assert.equal(isImeEvent({ isComposing: true, key: "a", keyCode: 65 }), true);
  assert.equal(isImeEvent({ nativeEvent: { isComposing: true }, key: "a", keyCode: 65 }), true);
  assert.equal(isImeEvent({ isComposing: false, key: "Process", keyCode: 229 }), true);
  assert.equal(isImeEvent({ isComposing: false, key: "\\", keyCode: 220 }), false);
});

test("technique-markdown compiles injection tiers, normalizes fields, and formats markdown", () => {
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
});

test("章节引用保留精确 ID、首个同号、序位、标题和引文优先级", () => {
  const chapters = [
    { id: "extra-7", title: "旧梦" },
    { id: "ch-007", title: "归途" },
    { id: "尾声", title: "雪落" },
  ];
  const index = buildCitationIndex(chapters);
  assert.equal(extractCitation("CH-007", index).ordinal, 2);
  assert.equal(extractCitation("ch-0007", index).ordinal, 1);
  assert.equal(extractCitation("第7章", index).ordinal, 1);
  assert.equal(extractCitation("第3章", index).ordinal, 3);
  const gaps = buildCitationIndex([
    { id: "ch-001", position: 1, title: "旧梦" },
    { id: "ch-003", position: 3, title: "归途" },
  ]);
  assert.equal(extractCitation("第3章", gaps).ordinal, 3);
  assert.equal(extractCitation("第2章", gaps), null);
  assert.equal(
    extractCitation("雪落「风雪中他终于回到了故乡」", index).excerpt,
    "风雪中他终于回到了故乡",
  );
  assert.equal(extractCitation("无匹配内容", index), null);
});

test("applyProposal 对未知 proposal.kind 显式抛错而非静默返回", async () => {
  await assert.rejects(
    () =>
      applyProposal(
        { mode: "fanqie", path: "/tmp/book" },
        {
          id: "prop-unknown",
          kind: "unknown.kind",
          title: "未知类型提案",
          fields: [],
          payload: {},
        },
      ),
    /不支持的提案类型：unknown\.kind/,
  );
});

test("normalizePathCompareKey 统一 Windows 盘符大小写与斜杠并保留 POSIX 大小写", () => {
  assert.equal(
    normalizePathCompareKey("D:\\Works\\Book\\"),
    normalizePathCompareKey("d:/works/book"),
  );
  assert.equal(normalizePathCompareKey("D:\\Works\\\\Book"), "d:/works/book");
  assert.equal(normalizePathCompareKey("C:\\"), normalizePathCompareKey("c:/"));
  assert.equal(
    normalizePathCompareKey("\\\\Server\\Share\\Book\\"),
    normalizePathCompareKey("//server/share/book"),
  );
  assert.equal(normalizePathCompareKey("/Users/Alice/Book/"), "/Users/Alice/Book");
  assert.notEqual(
    normalizePathCompareKey("/Users/Alice/Book"),
    normalizePathCompareKey("/users/alice/book"),
  );
  assert.equal(normalizePathCompareKey(""), "");
});

test("isEditorPending 识别 recovering 态；releaseRecovered 支持强删死窗口孤儿暂存并校验字节一致", () => {
  assert.equal(
    isEditorPending({
      dirty: false,
      saving: false,
      recovering: true,
      version: 1,
      discard: () => {},
    }),
    true,
  );
  assert.equal(
    isEditorPending({
      dirty: false,
      saving: false,
      recovering: false,
      version: 1,
      discard: () => {},
    }),
    false,
  );

  const mem = new Map();
  const prevWindow = globalThis.window;
  const mockStorage = {
    get length() {
      return mem.size;
    },
    key(i) {
      return [...mem.keys()][i] ?? null;
    },
    getItem(k) {
      return mem.has(k) ? mem.get(k) : null;
    },
    setItem(k, v) {
      mem.set(k, String(v));
    },
    removeItem(k) {
      mem.delete(k);
    },
    clear() {
      mem.clear();
    },
  };
  globalThis.window = {
    localStorage: mockStorage,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
    },
  };
  try {
    const key = chapterDraftKey({ work: "/book", chapter: "ch-001", slot: "official" });
    const orphanSlot = `${key}:instance:deadwindow01`;
    const raw = JSON.stringify({
      text: "崩溃窗口留下的正文",
      title: "第一章",
      baseRevision: "rev-1",
      savedAt: 1700000000000,
    });
    mem.set(orphanSlot, raw);

    const found = recoveries(key, "磁盘原正文", "第一章");
    assert.equal(found.length, 1);
    assert.equal(found[0].own, false);

    // 默认非强制释放仅忽略，不删其他窗口的槽位
    releaseRecovered(found[0], false);
    assert.equal(mem.has(orphanSlot), true);

    // 若槽位内容在确认期间被并发改写，强制删除亦不会误删
    mem.set(
      orphanSlot,
      JSON.stringify({
        text: "并发更新后的新内容",
        title: "第一章",
        baseRevision: "rev-1",
        savedAt: 1700000005000,
      }),
    );
    releaseRecovered(found[0], true);
    assert.equal(mem.has(orphanSlot), true);

    // 重新读取到最新快照后强制丢弃，永久清理死窗口槽位
    const latest = recoveries(key, "磁盘原正文", "第一章");
    assert.equal(latest.length, 1);
    releaseRecovered(latest[0], true);
    assert.equal(mem.has(orphanSlot), false);
    assert.equal(recoveries(key, "磁盘原正文", "第一章").length, 0);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
