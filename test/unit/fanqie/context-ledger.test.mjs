import assert from "node:assert/strict";
import test from "node:test";
import { selectHistory } from "../../../packages/fanqie/src/context/boundary.ts";
import { validateBible } from "../../../packages/fanqie/src/bible/io.ts";
import { buildPlanArcBlock } from "../../../packages/fanqie/src/context/layers.ts";
import { describeSources } from "../../../packages/fanqie/src/context/sources.ts";

const at = "2026-12-26T00:00:00Z";
const provenance = (extra = {}) => ({ source: "ledger", at, ...extra });
const row = (position) => ({
  id: `ch-${String(position).padStart(3, "0")}`,
  position,
  revision: `rev-${position}`,
  title: `第${position}章`,
});

test("上下文事实过滤保留正常账本写入，仍排除未来章号", () => {
  const bible = validateBible({
    entities: [
      {
        id: "ent-ledger",
        kind: "character",
        name: "方圆",
        aliases: [],
        summary: "旧账房",
        locked: [],
        provenance: provenance(),
      },
      {
        id: "ent-future",
        kind: "character",
        name: "未来人物",
        aliases: [],
        summary: "",
        locked: [],
        provenance: provenance({ chapter: 9 }),
      },
    ],
    states: [
      {
        id: "st-ledger",
        entity: "ent-ledger",
        field: "伤势",
        value: "轻伤",
        since: 1,
        mode: "replace",
        status: "confirmed",
        provenance: provenance(),
      },
    ],
    rollups: [
      {
        id: "rollup-ledger",
        scope: "act",
        volume: 1,
        title: "第一幕",
        startChapter: 1,
        endChapter: 2,
        summary: "账本来源的阶段摘要",
        keyTurns: [],
        openThreads: [],
        provenance: provenance(),
      },
      {
        id: "rollup-plan",
        scope: "act",
        volume: 1,
        title: "第一幕",
        startChapter: 1,
        endChapter: 2,
        summary: "计划来源的阶段摘要",
        keyTurns: [],
        openThreads: [],
        provenance: { source: "plan", at },
      },
    ],
    style: { contract: "", rules: [], voiceSamples: [] },
  });
  const { bible: selected, view, exclusions } = selectHistory(bible, [row(1), row(2), row(3)], 3);
  assert.deepEqual(
    selected.entities.map((e) => e.id),
    ["ent-ledger"],
  );
  assert.deepEqual(
    selected.states.map((s) => s.id),
    ["st-ledger"],
  );
  assert.deepEqual(
    selected.rollups.map((r) => r.id),
    ["rollup-ledger", "rollup-plan"],
  );
  assert.deepEqual(
    view.entities.map((e) => e.id),
    ["ent-ledger"],
  );
  assert.equal(
    exclusions.some((line) => line.includes("动态信息缺少来源章")),
    false,
  );
});

test("已结算幕卷摘要进入章节装包的阶段记忆块", () => {
  const result = buildPlanArcBlock(
    {
      position: 5,
      purpose: "draft",
      view: { rollups: [] },
      archives: [
        {
          scope: "act",
          startChapter: 1,
          endChapter: 3,
          summary: "第一幕以主角交出账本收束。",
          revision: "archive-rev",
        },
      ],
    },
    800,
  );
  assert.ok(result.block);
  assert.match(result.block.text, /已结算幕\/卷交接/);
  assert.match(result.block.text, /第一幕以主角交出账本收束/);
});

test("未揭底牌不伪造排除计数，目标章揭示范围不因试读边界提前", () => {
  const bible = validateBible({
    entities: [
      {
        id: "ent-secret",
        kind: "character",
        name: "沈砚",
        aliases: [],
        summary: "旧账房",
        hiddenCard: "北墙后的密室",
        revealAt: 3,
        locked: [],
        provenance: provenance(),
      },
      {
        id: "ent-later",
        kind: "character",
        name: "客商",
        aliases: [],
        summary: "往来客商",
        hiddenCard: "官府暗桩",
        revealAt: 5,
        locked: [],
        provenance: provenance(),
      },
    ],
    states: [],
    rollups: [],
    style: { contract: "", rules: [], voiceSamples: [] },
  });
  const normal = selectHistory(bible, [row(1), row(2)], 2);
  assert.equal(
    normal.exclusions.some((line) => line.includes("底牌尚未揭示")),
    false,
  );
  assert.match(
    normal.view.entities.find((entity) => entity.id === "ent-secret")?.summary ?? "",
    /北墙后的密室/,
  );
  assert.equal(
    normal.view.entities.find((entity) => entity.id === "ent-later")?.hiddenCard,
    undefined,
  );
  assert.doesNotMatch(
    normal.view.entities.find((entity) => entity.id === "ent-later")?.summary ?? "",
    /官府暗桩/,
  );
  const trialDefault = selectHistory(bible, [row(1)], 1);
  assert.doesNotMatch(
    trialDefault.view.entities.find((entity) => entity.id === "ent-secret")?.summary ?? "",
    /北墙后的密室/,
  );
  const trialTarget = selectHistory(bible, [row(1)], 1, 3);
  assert.match(
    trialTarget.view.entities.find((entity) => entity.id === "ent-secret")?.summary ?? "",
    /北墙后的密室/,
  );
});

test("装包来源把静态核心归入风味组、审读目标归入其他组", () => {
  const block = (id, kind, label) => ({
    id,
    layer: 6,
    text: label,
    tokens: 1,
    required: false,
    reason: label,
    source: { kind, ref: id },
  });
  const groups = describeSources({
    prefix: [block("l6-static-core", "plan", "全书核心"), block("l6-plan-arc", "plan", "当幕")],
    suffix: [block("review-target", "chapter", "审读目标")],
  });
  const ids = Object.fromEntries(
    groups.map((group) => [group.key, group.blocks.map((item) => item.id)]),
  );
  assert.deepEqual(ids.flavor, ["l6-static-core"]);
  assert.deepEqual(ids.arc, ["l6-plan-arc"]);
  assert.deepEqual(ids.other, ["review-target"]);
});
