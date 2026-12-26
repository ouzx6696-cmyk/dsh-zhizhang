import assert from "node:assert/strict";
import test from "node:test";
import { WritingProfileSchema } from "../../../packages/fanqie/src/schemas.ts";
import { inspectChapterDualTrack } from "../../../packages/fanqie/src/studio.ts";

test("风味词按硬禁/复核/豁免处置，strict 只升级硬禁词", () => {
  const phrase = "他按下墙上的按钮，灯忽然亮了。";
  const strict = inspectChapterDualTrack(phrase, {
    writing: WritingProfileSchema({ flavor: { hardBans: ["按钮"], strict: true } }),
  });
  assert.ok(strict.hardIssues.some((item) => item.code === "flavor_clash"));
  assert.equal(
    strict.track2.some((item) => item.code === "flavor_clash"),
    false,
  );

  const relaxed = inspectChapterDualTrack(phrase, {
    writing: WritingProfileSchema({ flavor: { hardBans: ["按钮"] } }),
  });
  assert.equal(
    relaxed.hardIssues.some((item) => item.code === "flavor_clash"),
    false,
  );
  assert.ok(relaxed.track2.some((item) => item.code === "flavor_clash"));

  const reviewed = inspectChapterDualTrack(phrase, {
    writing: WritingProfileSchema({ flavor: { reviewTerms: ["按钮"], strict: true } }),
  });
  assert.equal(
    reviewed.hardIssues.some((item) => item.code === "flavor_clash"),
    false,
  );
  assert.ok(reviewed.track2.some((item) => item.code === "flavor_clash"));

  const exempted = inspectChapterDualTrack("他按下机关按钮，灯忽然亮了。", {
    writing: WritingProfileSchema({
      flavor: { hardBans: ["按钮"], exemptions: ["机关按钮"], strict: true },
    }),
  });
  assert.equal(
    exempted.track2.some((item) => item.code === "flavor_clash"),
    false,
  );
  assert.equal(
    exempted.hardIssues.some((item) => item.code === "flavor_clash"),
    false,
  );

  const named = inspectChapterDualTrack("林川推门进来，抖落一身雨水。", {
    writing: WritingProfileSchema({
      nameExemptions: ["林川"],
      flavor: { hardBans: ["林川"], strict: true },
    }),
  });
  assert.equal(
    named.track2.some((item) => item.code === "flavor_clash"),
    false,
  );
  assert.equal(
    named.hardIssues.some((item) => item.code === "flavor_clash"),
    false,
  );
});

test("连续电报句、报告式罗列、机械动作复读与台账入文各有边界", () => {
  const staccato = inspectChapterDualTrack("他走了。她来了。门开了。风停了。雨落了。", {
    writing: WritingProfileSchema({ flavor: { strict: true } }),
  });
  assert.ok(staccato.track2.some((item) => item.code === "telegraph_staccato"));
  const scripted = inspectChapterDualTrack("他走了。她来了。门开了。风停了。雨落了。", {
    writing: WritingProfileSchema({ register: "分镜剧本" }),
  });
  assert.equal(
    scripted.track2.some((item) => item.code === "telegraph_staccato"),
    false,
  );

  const listBody = "首先，他推开门。其次，他走进屋。最后，他关上门。";
  const listed = inspectChapterDualTrack(listBody);
  assert.ok(listed.track2.some((item) => item.code === "report_list_style"));
  const report = inspectChapterDualTrack(listBody, {
    writing: WritingProfileSchema({ register: "工作报告" }),
  });
  assert.equal(
    report.track2.some((item) => item.code === "report_list_style"),
    false,
  );

  const repeat = inspectChapterDualTrack(
    "他点了点头，转身往巷子里走去。她点了点头，把茶碗放回桌上。老人点了点头，没有再多说话。",
  );
  assert.ok(repeat.track2.some((item) => item.code === "mech_swap_repeat"));

  const ledger = inspectChapterDualTrack("他合上账本。\n本章目标：让他离开。");
  assert.ok(ledger.track2.some((item) => item.code === "ledger_in_prose"));
  const quoted = inspectChapterDualTrack("他念道：“伏笔编号：七。”");
  assert.equal(
    quoted.track2.some((item) => item.code === "ledger_in_prose"),
    false,
  );
});
