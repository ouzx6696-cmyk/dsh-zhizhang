import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { executeTool } from "@zhizhang/core/tool";
import { commands as f, fanqieModule, fanqieTools } from "@zhizhang/fanqie";
import { withTempDir } from "../../support/fixtures.mjs";
import { createTestToolContext } from "../../support/harness.mjs";

const premise = "信使每送一封家书，就会丢掉一段关于收信人的记忆。";
const id = (n) => "ch-" + String(n).padStart(3, "0");
async function book(run) {
  await withTempDir("zz-promise-", async (root) => {
    const work = path.join(root, "letters");
    await f.createWork(work, { id: "letters", title: "夜邮", grade: "standard" });
    await fs.writeFile(path.join(work, "plan", "premise.md"), premise);
    const target = { mode: "fanqie", path: work };
    const ctx = createTestToolContext(root, { role: "lead", target });
    const tools = fanqieTools("lead", target);
    const call = (name, args) =>
      executeTool(
        tools.find((t) => t.name === name),
        args,
        ctx,
      );
    const build = (n, extra = {}) =>
      call("context_build", { chapterId: id(n), renderText: true, ...extra });
    await run({ work, call, build, target });
  });
}
const outline = (position) => ({
  position,
  title: "错投",
  synopsis: "夜邮抵达旧桥。",
  conflict: "邮件需要本人签收。",
  hook: "门内有人哭。",
});

test("立项 premise 进入首章、C16 与全局锚点；显式读者承诺优先，半章不重新起笔", async () =>
  book(async ({ work, build, target }) => {
    const first = await build(1);
    assert.equal(first.route, "opening");
    assert.equal(first.promiseSource, "premise");
    assert.ok(first.prefixText.includes(premise));
    // Opt-in：仅有 premise.md、未显式声明 readerPromise 或章纲承诺字段时，不强行注入承诺复核
    assert.doesNotMatch(first.suffixText, /本章承诺复核/);
    assert.ok((await fanqieModule.buildWorkAnchor(target)).includes(premise));
    await f.saveChapter(work, { chapterId: id(1), title: "小巷", body: "我松开手。" });
    const continued = await build(1, { continueFromExisting: true });
    assert.equal(continued.route, "continuation");
    assert.doesNotMatch(continued.suffixText, /首章起笔/);
    assert.match(continued.suffixText, /我松开手。/);
    await f.saveChapter(work, { chapterId: id(15), title: "父亲", body: "父亲在门外等我。" });
    // Opt-in：未声明 readerPromise 且章纲无承诺/延期字段时，不注入承诺核对提示
    const plainLater = await build(16);
    assert.equal(plainLater.canStage, true);
    assert.doesNotMatch(plainLater.suffixText, /读者承诺核对/);
    const plan = await f.saveWorkPlan(work, {
      outlines: [
        {
          ...outline(14),
          deferUntil: 16,
          deferReason: "留待交信",
          promiseConsequence: "忘掉父亲的脸",
        },
        { ...outline(16), promiseChoice: "把退信交回父亲", promiseConsequence: "再认不出他" },
      ],
    });
    assert.equal(plan.outlines[1].promiseChoice, "把退信交回父亲");
    const later = await build(16);
    assert.equal(later.canStage, true);
    assert.ok(later.prefixText.includes(premise));
    assert.match(later.suffixText, /忘掉父亲的脸/);
    assert.match(later.suffixText, /再认不出他/);
    assert.match(later.suffixText, /父亲在门外等我/);
    const card = {
      format: FORMAT_VERSION,
      title: "夜邮",
      genre: "奇幻",
      hook: "信使怕猫",
      targetAudience: "读者",
      sellingPoints: ["猫"],
      readerPromise: "每封信改变收信人的过去。",
    };
    await fs.writeFile(path.join(work, "plan", "card.json"), JSON.stringify(card));
    const explicit = await build(16);
    assert.equal(explicit.promiseSource, "readerPromise");
    assert.ok(explicit.prefixText.includes(card.readerPromise));
    assert.ok(!explicit.prefixText.includes(premise));
    assert.ok((await fanqieModule.buildWorkAnchor(target)).includes(card.readerPromise));
    // 显式声明 readerPromise 后，首章起笔激活「第一屏」承诺复核提示
    const explicitOpening = await build(1, { continueFromExisting: false });
    assert.match(explicitOpening.suffixText, /第一屏/);
  }));

for (const story of [
  {
    n: 1,
    choice: "我把信递给了父亲。",
    loss: "他问我家住哪里，我竟想不起他是谁。",
    other: "信使在门前把九枚铜钱排成三行。每行三枚，磨损的那枚放在中间。",
  },
  {
    n: 16,
    choice: "为了让母亲赶上末班船，我把告别信塞进了她手里。",
    loss: "船开时，我已听不出岸上哪一声在叫我的小名。",
    other: "信使念了一遍家书、投递和失去记忆的规矩。然后他把铜钱擦了三遍，逐一排好。",
  },
]) {
  test(
    "C" + String(story.n).padStart(2, "0") + " 同题双对照：机械通过与读者承诺原句定位互不冒充",
    async () =>
      book(async ({ work, call }) => {
        const { n, choice, loss, other } = story;
        const chapterId = id(n);
        const act = (revision, c = choice, l = loss) =>
          call("quality_gate", {
            scope: "act",
            startPosition: n,
            endPosition: n,
            promiseEvidence: [{ chapterId, revision, choiceQuote: c, consequenceQuote: l }],
          });
        const good = await f.saveChapter(work, {
          chapterId,
          title: "家书",
          body: choice + "\n\n" + loss,
        });
        const a = await act(good.meta.revision);
        assert.equal(a.mechanicalPassed, true);
        assert.equal(a.promiseReview.requiresAuthorReview, true);
        assert.equal(a.promiseReview.anchor.text, premise);
        const found = a.promiseReview.checkpoints[0].evidence;
        assert.equal(found.state, "located");
        assert.equal(found.choice.line, 1);
        assert.equal(found.consequence.line, 3);
        const flat = await f.saveChapter(work, {
          chapterId,
          title: "家书",
          body: other,
          expectedRevision: good.meta.revision,
        });
        const b = await act(flat.meta.revision);
        assert.equal(b.mechanicalPassed, true);
        assert.equal(b.promiseReview.requiresAuthorReview, true);
        assert.equal(b.promiseReview.checkpoints[0].evidence.state, "not_located");
        assert.equal(
          (await act(good.meta.revision)).promiseReview.checkpoints[0].evidence.state,
          "stale",
        );
        // Even two located details from the flat passage cannot award a semantic pass.
        const details = other.split("。");
        const irrelevant = await act(flat.meta.revision, details[0], details[1]);
        assert.equal(irrelevant.promiseReview.located, 1);
        assert.equal(irrelevant.promiseReview.requiresAuthorReview, true);
        assert.equal(irrelevant.promiseReview.passed, undefined);
      }),
  );
}

test("超预算保留作者原话一次、不签发暂存票；旧票、隐式暂存均拒绝，重装包可恢复", async () =>
  book(async ({ build, call }) => {
    const note = "临时作者指令：" + "请保留父亲说的那句话。".repeat(145);
    const stage = (extra) =>
      call("draft_stage", {
        chapterId: id(1),
        title: "回信",
        body: "我夹着信。".repeat(30),
        ...extra,
      });
    const first = await build(1);
    assert.ok(first.contextId);
    const blocked = await build(1, { budgetTokens: 800, note });
    assert.equal(blocked.suffixText.split(note).length, 2);
    assert.equal(blocked.canStage, false);
    assert.equal(blocked.contextId, undefined);
    assert.equal(blocked.degraded, true);
    assert.ok(blocked.overBy > 0);
    assert.equal(blocked.overBy, blocked.estimate - blocked.budgetTokens);
    assert.equal((await stage({})).code, "gate.denied");
    assert.equal((await stage({ contextId: first.contextId })).code, "storage.conflict");
    const next = await build(1, { budgetTokens: 8000, note });
    assert.equal(next.canStage, true);
    assert.equal((await stage({ contextId: next.contextId })).ok, true);
  }));

test("工具传输上限独立于 token 预算；不能带着被截断的写前包暂存", async () =>
  book(async ({ work, build }) => {
    await f.saveChapter(work, { chapterId: id(1), title: "长信", body: "桥头发信。".repeat(5300) });
    const ctx = await build(2, { budgetTokens: 150000, maxActHan: 60000 });
    assert.equal(ctx.canStage, false);
    assert.equal(ctx.contextId, undefined);
    assert.equal(ctx.overBy, 0);
    assert.match(ctx.blockers.join(""), /工具返回上限/);
    const retry = await build(2, { noProse: true });
    assert.equal(retry.canStage, true);
  }));

test("诊断码仅过滤输出；缺紧邻上章不拼接更早正文也不能签发接续票", async () =>
  book(async ({ work, call, build }) => {
    const body = "上一章写到这里。";
    const gate = (args) => call("quality_gate", { ...args, codes: ["never_matches"] });
    const text = await gate({ scope: "text", text: body });
    assert.equal(text.hygienePassed, false);
    assert.ok(text.hiddenHygieneIssues >= 1);
    assert.deepEqual(text.track1, []);
    await f.saveChapter(work, { chapterId: id(1), title: "题目", body });
    const chapter = await gate({ scope: "chapter", chapterId: id(1) });
    assert.equal(chapter.hygienePassed, false);
    assert.equal(chapter.mechanicalPassed, false);
    assert.deepEqual(chapter.chapters[0].track1, []);
    const range = await gate({ scope: "range", startPosition: 1, endPosition: 1 });
    assert.equal(range.hygieneFlagged, 1);
    assert.equal(range.mechanicalPassed, false);
    const seam = await gate({ scope: "seam", chapterId: id(3), text: "他在桥头等。" });
    assert.equal(seam.complete, false);
    const blocked = await build(3);
    assert.equal(blocked.canStage, false);
    assert.equal(blocked.contextId, undefined);
  }));
