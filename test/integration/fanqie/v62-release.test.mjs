// V6.1 发布回归：临时作品、正式工作台命令、模拟模型、真实备份与导出。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { executeTool } from "@zhizhang/core/tool";
import { commands as f, fanqieModule, fanqieTools } from "@zhizhang/fanqie";
import { toutiaoTools } from "@zhizhang/toutiao";
import { dispatchWorkbenchCommand as dispatch } from "../../../apps/desktop/src/main/commands.js";
import { exportTarget } from "../../../apps/desktop/src/main/services/export.js";
import { title, body, card } from "../../support/article-sample.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import {
  createTestToolContext,
  createTestCommandContext,
  createTestSessionManager,
  createFakeAgentPort,
} from "../../support/harness.mjs";

const conflict = { code: "storage.conflict" };
const denied = { code: "gate.denied" };
const id = (n) => "ch-" + String(n).padStart(3, "0");
const backup = (...args) => promisify(execFile)(process.execPath, ["scripts/backup.mjs", ...args]);
const outline = (position, title) => ({
  position,
  title,
  synopsis: "抵达车站",
  conflict: "列车晚点",
  hook: "灯熄灭",
});
function regression(name, exercise) {
  test(name, () =>
    withTempDir("zz-v61r-", async (root) => {
      const ctx = createTestCommandContext(root);
      const send = (command, input) => dispatch({ command, input }, ctx);

      const callFor = (target) => {
        const tc = createTestToolContext(root, { role: "lead", target });
        const defs = (target.mode === "fanqie" ? fanqieTools : toutiaoTools)("lead", target);
        return (name, args) =>
          executeTool(
            defs.find((v) => v.name === name),
            args,
            tc,
          );
      };
      const book = async (name) => {
        const work = path.join(root, name);
        const target = { mode: "fanqie", path: work };
        await f.createWork(work, { id: name, title: "邮局", grade: "standard" });
        return { work, target, call: callFor(target) };
      };
      const article = async (name) => {
        const group = path.join(root, name);
        await fs.mkdir(group);
        const { articleDir } = await send("toutiao.article.create", {
          root: group,
          genre: "微头条",
          driver: "账本型",
          title,
        });
        const target = { mode: "toutiao", path: articleDir };
        await fs.writeFile(path.join(articleDir, "card.json"), JSON.stringify(card));
        const initial = await send("toutiao.draft.get", { articleDir });
        return { articleDir, target, group, initial, call: callFor(target) };
      };

      const copy = (target, extra = {}) =>
        exportTarget(target, { format: "copy", ...extra }, ctx, { kind: "web", copy: () => {} });
      await exercise({ root, ctx, send, book, article, copy });
    }),
  );
}

// 仅解包本测试自建 DOCX 的正文。核对中央目录而非只断言 PK 文件头。
function documentXml(archive) {
  const eocd = archive.lastIndexOf(Buffer.from("504b0506", "hex"));
  assert.ok(eocd >= 0);
  for (let at = archive.readUInt32LE(eocd + 16); at < eocd;) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50);
    const length = archive.readUInt16LE(at + 28);
    if (archive.toString("utf8", at + 46, at + 46 + length) === "word/document.xml") {
      const offset = archive.readUInt32LE(at + 42);
      const start =
        offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
      const part = archive.subarray(start, start + archive.readUInt32LE(at + 20));
      const method = archive.readUInt16LE(at + 10);
      assert.ok(method === 0 || method === 8);
      return (method === 8 ? inflateRawSync(part) : part).toString("utf8");
    }
    at += 46 + length + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  assert.fail("缺少 DOCX 正文");
}

regression(
  "同号换版不串书卡；正式规划改变拒绝旧提案；旧分文件提案能重读后确认",
  async ({ book, send }) => {
    const { work } = await book("versions");
    const proposalId = "winter";
    const promote = ({ revision, baseRevision }) =>
      send("fanqie.plan.promote", { work, proposalId, revision, baseRevision });
    const draftA = await f.stagePlanProposal(work, {
      proposalId,
      outlines: [outline(16, "甲版")],
      card: {
        title: "夜航",
        genre: "悬疑",
        hook: "邮局里的一盏灯",
        sellingPoints: ["邮票"],
        targetAudience: "悬疑爱好者",
        readerPromise: "寄信会失忆",
      },
    });
    const draftB = await f.stagePlanProposal(work, { proposalId, outlines: [outline(16, "乙版")] });
    assert.notEqual(draftA.revision, draftB.revision);
    await assert.rejects(promote(draftA), conflict);
    assert.deepEqual((await f.readWorkPlan(work)).outlines, []);
    const before = {
      ...outline(16, "原版"),
      promiseChoice: "交出照片",
      promiseConsequence: "失去回忆",
      deferUntil: 18,
      deferReason: "到站再揭示",
    };
    await f.saveWorkPlan(work, { outlines: [before] });
    await assert.rejects(promote(draftB), conflict);
    assert.deepEqual(
      (await f.readWorkPlan(work)).outlines.map((v) => v.title),
      ["原版"],
    );
    await promote(await f.inspectPlanProposal(work, proposalId));
    const plan = await f.readWorkPlan(work);
    assert.equal(plan.card, undefined);
    assert.equal(plan.outlines[0].title, "乙版");
    for (const field of ["promiseChoice", "promiseConsequence", "deferUntil", "deferReason"])
      assert.equal(plan.outlines[0][field], before[field]);
    const legacy = path.join(work, "plan", "proposals", "legacy");
    await fs.mkdir(legacy, { recursive: true });
    await fs.writeFile(path.join(legacy, "outline.json"), JSON.stringify([outline(17, "旧提案")]));
    const shown = await f.inspectPlanProposal(work, "legacy");
    await f.promotePlanProposal(work, "legacy", undefined, undefined, shown);
    assert.deepEqual(
      (await f.readWorkPlan(work)).outlines.map((v) => v.title),
      ["乙版", "旧提案"],
    );
  },
);

regression("同一会话补入最新承诺，旧写前票与早先候选均不能提交", async ({ root, book, send }) => {
  const { work, target, call } = await book("promise");
  const A = "旧版：寄信会失去记忆",
    B = "新版：寄信能找回记忆";
  const promote = async (key, promise) => {
    const shown = await f.stagePlanProposal(work, {
      proposalId: key,
      card: {
        title: "海边",
        genre: "奇幻",
        hook: "邮局重开",
        sellingPoints: ["信件"],
        targetAudience: "奇幻读者",
        readerPromise: promise,
      },
    });
    await send("fanqie.plan.promote", {
      work,
      proposalId: key,
      revision: shown.revision,
      baseRevision: shown.baseRevision,
    });
  };
  await promote("first", A);
  const portLog = [];
  const { manager } = createTestSessionManager(path.join(root, "state"), {
    modeSpec: fanqieModule,
    port: () =>
      createFakeAgentPort(async (req) => {
        const msg = JSON.stringify(req.messages);
        portLog.push({
          systemOld: req.system.includes(A),
          systemNew: req.system.includes(B),
          messagesOld: msg.includes(A),
          messagesNew: msg.includes(B),
        });
        return {
          text: "已记录。",
          toolCalls: [],
          usage: { input: 5, cachedInput: 0, output: 5 },
          cost: 0,
        };
      }),
  });
  const sendText = async (text, conversationId) => {
    const started = await manager.send(target, { text, conversationId });
    await manager.idle(target);
    return started.conversationId;
  };
  try {
    const cid = await sendText("梳理主线");
    const oldPacket = await call("context_build", { chapterId: id(1), renderText: true });

    const chosen = { chapterId: id(1), candidateId: "first" };
    await f.stageCandidateDraft(work, {
      ...chosen,
      title: "旧约",
      body: "他赶到邮局时已经晚了。",
      expectedPlanRevision: (await f.inspectPlanProposal(work, "first")).baseRevision,
    });
    const prev = await f.readCandidate(work, chosen.chapterId, chosen.candidateId);
    await promote("second", B);
    await assert.rejects(
      f.acceptCandidate(work, {
        ...chosen,
        expectedRevision: "",
        expectedCandidateRevision: prev.revision,
      }),
      conflict,
    );
    await sendText("再次梳理主线", cid);
    const stale = await call("draft_stage", {
      chapterId: id(1),
      contextId: oldPacket.contextId,
      title: "未寄出的家书",
      body: "每寄出一封信，我就会忘掉一个人。".repeat(5),
    });
    const freshPacket = await call("context_build", { chapterId: id(1), renderText: true });

    assert.equal(portLog[1].systemOld, true);
    assert.equal(portLog[1].messagesNew, true);
    assert.ok(oldPacket.prefixText.includes(A));
    assert.equal(stale.code, "storage.conflict");
    assert.equal(stale.candidateId, undefined);
    assert.ok(freshPacket.prefixText.includes(B));
    assert.deepEqual(await f.listChapters(work), []);
  } finally {
    await manager.dispose();
  }
});

regression(
  "章节级规划快照：补充无关后续章纲不废止前章写前票与待审候选，改动本章章纲则拦截",
  async ({ book }) => {
    const { work, call } = await book("scoped-plan");
    await f.saveWorkPlan(work, { outlines: [outline(1, "首章"), outline(2, "次章")] });
    const pkt = await call("context_build", { chapterId: id(1), renderText: true });
    assert.ok(pkt.contextId);
    // 滚动补充第 10 章章纲不影响第 1 章的写前票与待审候选
    await f.saveWorkPlan(work, {
      outlines: [outline(1, "首章"), outline(2, "次章"), outline(10, "远景伏笔")],
    });
    const staged = await call("draft_stage", {
      chapterId: id(1),
      contextId: pkt.contextId,
      title: "首章",
      body: "林川推开邮局大门，檐角铜铃轻轻一响。".repeat(4),
    });
    assert.equal(staged.ok, true);
    const cand = await f.readCandidate(work, id(1), staged.candidateId);
    // 再次补充第 11 章章纲仍允许采纳第 1 章候选
    await f.saveWorkPlan(work, {
      outlines: [
        outline(1, "首章"),
        outline(2, "次章"),
        outline(10, "远景伏笔"),
        outline(11, "更远章节"),
      ],
    });
    const accepted = await f.acceptCandidate(work, {
      chapterId: id(1),
      candidateId: staged.candidateId,
      expectedRevision: "",
      expectedCandidateRevision: cand.revision,
    });
    assert.equal(accepted.meta.id, id(1));

    // 但改动第 1 章自身章纲时，旧票必须被拦截
    const pkt2 = await call("context_build", { chapterId: id(1), renderText: true });
    await f.saveWorkPlan(work, {
      outlines: [
        outline(1, "首章改纲"),
        outline(2, "次章"),
        outline(10, "远景伏笔"),
        outline(11, "更远章节"),
      ],
    });
    const stale = await call("draft_stage", {
      chapterId: id(1),
      contextId: pkt2.contextId,
      title: "首章",
      body: "旧纲正文。".repeat(10),
    });
    assert.equal(stale.code, "storage.conflict");
  },
);

regression("相同标题与正文的候选不产生采纳、历史或审读升级", async ({ book }) => {
  const { work } = await book("nochange");
  const key = { chapterId: id(1), candidateId: "copy" };
  const text = { title: "寄信", body: "邮局关门了。" };
  const original = await f.saveChapter(work, { chapterId: id(1), ...text });
  await f.stageCandidateDraft(work, {
    ...key,
    ...text,
    review: { verdict: "pass", issues: [], summary: "已审读。" },
  });
  const next = await f.readCandidate(work, key.chapterId, key.candidateId);
  await assert.rejects(
    f.acceptCandidate(work, {
      ...key,
      expectedRevision: original.meta.revision,
      expectedCandidateRevision: next.revision,
    }),
    denied,
  );
  assert.equal((await f.readChapter(work, id(1))).meta.status, "drafted");
  assert.equal((await f.listCandidates(work))[0].accepted, false);
  assert.deepEqual(await f.listChapterHistory(work, id(1)), []);
});

regression(
  "合章前阻止承诺相互覆盖，合章后历史随稿、延期随号、腾出的章号不继承旧稿",
  async ({ book, send }) => {
    const { work, call } = await book("fold");
    const outlines = [];
    for (let n = 1; n <= 5; n++) {
      const title = "原第" + n + "章",
        chapter = id(n);
      const first = await f.saveChapter(work, { chapterId: chapter, title, body: title + "早稿" });
      await f.saveChapter(work, {
        chapterId: chapter,
        title,
        body: title + "新稿",
        expectedRevision: first.meta.revision,
      });
      outlines.push({
        position: n,
        title,
        synopsis: "前往邮局",
        conflict: "失约",
        hook: "停电",
        ...(n === 1
          ? {
              deferUntil: 5,
              deferReason: "原第五章再对质",
              promiseConsequence: "把哥哥的照片交给我",
            }
          : {}),
        ...(n === 3 ? { promiseChoice: "第三章要烧信", promiseConsequence: "第三章失去记忆" } : {}),
      });
    }

    await f.saveWorkPlan(work, {
      outlines: outlines.map((o) =>
        o.position === 2 ? { ...o, promiseChoice: "第二章要拆信" } : o,
      ),
    });
    const mergeInput = { work, chapterIds: [id(2), id(3)], renumberSubsequent: true };
    await assert.rejects(send("fanqie.chapter.merge", mergeInput), conflict);
    assert.equal((await f.listChapters(work)).length, 5);
    await f.saveWorkPlan(work, { outlines });
    await send("fanqie.chapter.merge", mergeInput);
    const row = await send("fanqie.chapter.get", { work, chapter: id(3) });
    const { snapshots } = await send("fanqie.chapter.history", { work, chapter: id(3) });
    const snap = await send("fanqie.chapter.history", {
      work,
      chapter: id(3),
      snapshot: snapshots[0].fileName,
    });
    const next = await send("fanqie.plan.get", { work });
    const gate = await call("quality_gate", {
      scope: "act",
      startPosition: 1,
      endPosition: 4,
      summaryOnly: true,
    });

    assert.equal(row.body, "原第4章新稿");
    assert.equal(snap.body, "原第4章早稿");
    assert.equal(next.outlines[0].deferUntil, 4);
    assert.equal(next.outlines[1].promiseChoice, "第三章要烧信");
    assert.deepEqual(gate.promiseReview.due, [id(4)]);
    await f.saveChapter(work, { chapterId: id(5), title: "新五", body: "写给新章的信。" });
    assert.deepEqual(await f.listChapterHistory(work, id(5)), []);
  },
);

regression(
  "复制、TXT、DOCX 保留公式、代号和符号；外改定稿不能沿用旧审定",
  async ({ root, ctx, book, send, copy }) => {
    const { work, target } = await book("exports");
    const chapter = id(1);
    const original = "邮局发货单上写着：2*3*4=24。代号是 PORT_BOX_A。公式 x_1 * y_2。";
    const created = await send("fanqie.chapter.save", {
      work,
      chapter,
      title: "家书",
      body: original,
      base: "",
    });
    const reviewed = await send("fanqie.chapter.review", {
      work,
      chapter,
      verdict: "pass",
      base: created.revision,
    });
    const final = await send("fanqie.chapter.finalize", { work, chapter, base: reviewed.revision });
    const first = await copy(target);

    assert.ok(first.content.includes(original));
    for (const format of ["txt", "docx"]) {
      const dest = path.join(root, "book." + format);
      await exportTarget(target, { format }, ctx, { kind: "web", pickSave: async () => dest });
      const bytes = await fs.readFile(dest);
      if (format === "txt") assert.equal(bytes.toString("utf8"), first.content);
      else assert.ok(documentXml(bytes).includes(original));
    }
    const file = path.join(work, "chapters", chapter + ".md");
    const revised = "邮局改成了机场，他把信退了回来。";
    await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace(original, revised));
    const changed = await f.readChapter(work, chapter);
    const pass = await f.preflightBookExport(work, { finalOnly: true });

    assert.notEqual(changed.meta.revision, final.revision);
    assert.equal(changed.meta.status, "final");
    assert.equal(changed.meta.editorPass, false);
    assert.equal(pass.ok, false);
    await assert.rejects(copy(target), denied);
    const reopened = await f.reopenChapter(work, chapter, changed.meta.revision);
    assert.equal(reopened.status, "drafted");
    const current = await f.readChapter(work, chapter);
    assert.equal(current.body, revised);
    assert.equal(current.meta.editorPass, false);
  },
);

regression(
  "头条混合版本按摘要还原，幂等保存保留验收，旧库按收据选稿",
  async ({ root, article, send, copy }) => {
    const { group, articleDir, initial, call } = await article("article-backup");
    await send("toutiao.draft.save", {
      articleDir,
      title,
      body: "旧稿：社区食堂还没开业。",
      revision: initial.revision,
    });

    const staged = await call("tt_draft_stage", { title, body, setAwaitingAccept: false });
    const newest = await send("toutiao.draft.get", { articleDir });
    await send("toutiao.article.transition", { articleDir, to: "待验收" });
    await send("toutiao.article.transition", {
      articleDir,
      to: "已验收",
      expectedRevision: newest.revision,
    });

    assert.equal(newest.file, staged.file);
    const saved = await send("toutiao.draft.save", {
      articleDir,
      title,
      body: body + "\n",
      revision: newest.revision,
    });
    assert.equal(path.basename(saved.draftPath), newest.file);
    await send("toutiao.article.deliver", {
      articleDir,
      title,
      body,
      expectedRevision: newest.revision,
    });
    const dest = path.join(root, "backup"),
      restored = path.join(root, "restored");
    await backup("--source", group, "--include-recovery", "--output", dest);
    assert.match((await backup("--verify", dest)).stdout, /备份校验通过/);
    await fs.cp(path.join(dest, "root-1"), restored, { recursive: true });
    const dir = path.join(restored, path.basename(articleDir));
    await fs.utimes(path.join(dir, "drafts", staged.file), 10, 10);
    const check = async () => {
      const draft = await send("toutiao.draft.get", { articleDir: dir });
      assert.equal(draft.file, newest.file);
      for (const includeDelivery of [false, true])
        assert.ok(
          (await copy({ mode: "toutiao", path: dir }, { includeDelivery })).content.includes(
            body.trim(),
          ),
        );
    };
    await check();
    await fs.unlink(path.join(dir, "draft-state.json"));
    await check();
    await fs.writeFile(path.join(dir, "drafts", staged.file), "外部改字");
    await assert.rejects(send("toutiao.draft.get", { articleDir: dir }), conflict);
  },
);

regression(
  "旧稿库没有证据时须选稿；过期选项不可用；选择不删除旧文；未交稿外改可恢复",
  async ({ article, send }) => {
    const { articleDir, initial, call } = await article("ambiguous");
    const old = await send("toutiao.draft.save", {
      articleDir,
      title,
      body: "旧稿",
      revision: initial.revision,
    });
    const newer = await call("tt_draft_stage", { title, body, setAwaitingAccept: false });
    await fs.unlink(path.join(articleDir, "draft-state.json"));
    await assert.rejects(send("toutiao.draft.get", { articleDir }), conflict);
    const choices = await send("toutiao.draft.choices", { articleDir });
    assert.equal(choices.length, 2);
    const choose = ({ file, digest }) => send("toutiao.draft.select", { articleDir, file, digest });
    await fs.writeFile(old.draftPath, "外部改动");
    await assert.rejects(
      choose(choices.find((c) => c.file === path.basename(old.draftPath))),
      conflict,
    );
    await choose(choices.find((c) => c.file === newer.file));
    assert.equal((await send("toutiao.draft.get", { articleDir })).file, newer.file);
    assert.equal(await fs.readFile(old.draftPath, "utf8"), "外部改动");
    assert.deepEqual(await send("toutiao.draft.choices", { articleDir }), []);

    // 未交稿草稿被外部直接修改后，可通过 choices/select 恢复而不死锁
    await fs.writeFile(path.join(articleDir, "drafts", newer.file), "# 外改标题\n\n外部直接润色。");
    await assert.rejects(send("toutiao.draft.get", { articleDir }), conflict);
    const recoverChoices = await send("toutiao.draft.choices", { articleDir });
    assert.ok(recoverChoices.some((c) => c.file === newer.file));
    await choose(recoverChoices.find((c) => c.file === newer.file));
    const recovered = await send("toutiao.draft.get", { articleDir });
    assert.equal(recovered.file, newer.file);
    assert.match(recovered.body, /外部直接润色/);
  },
);

test("工作台仅探测未决候选时跳过已处置正文，完整列表保留全部记录", async (t) => {
  await withTempDir("zz-pending-", async (root) => {
    const work = path.join(root, "long");
    await f.createWork(work, { id: "long", title: "夜航", grade: "standard" });
    const dir = path.join(work, "candidates", "ch-001");
    await fs.mkdir(dir, { recursive: true });
    for (let i = 0; i < 40; i++) {
      await fs.writeFile(path.join(dir, i + ".md"), "# 投递\n\n今天是第" + i + "天。");
      if (i === 39) continue;
      await fs.writeFile(path.join(dir, i + (i % 2 ? ".accepted.json" : ".rejected.json")), "{}");
    }
    const ctx = createTestCommandContext(root);
    const request = (pendingOnly) =>
      dispatch({ command: "fanqie.candidate.list", input: { work, pendingOnly } }, ctx);
    const reads = [];
    const read = fs.readFile;
    t.mock.method(fs, "readFile", async (file, ...options) => {
      if (typeof file === "string" && path.dirname(file) === dir && file.endsWith(".md"))
        reads.push(path.basename(file));
      return read(file, ...options);
    });
    const pending = await request(true);
    assert.deepEqual(
      pending.candidates.map((c) => c.id),
      ["39"],
    );
    assert.deepEqual(reads, ["39.md"]);
    assert.equal((await request(false)).candidates.length, 40);
    assert.equal(reads.length, 41);
  });
});
