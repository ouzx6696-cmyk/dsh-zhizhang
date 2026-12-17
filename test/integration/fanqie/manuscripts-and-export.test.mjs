import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sha256 } from "@zhizhang/core/fs";
import { commands as f } from "@zhizhang/fanqie";
import { commands as t, FIXED_DELIVERY_ENDING } from "@zhizhang/toutiao";
import { verifyClaimsAgainstSources } from "../../../packages/toutiao/src/domain/article-rules.js";
import { exportTarget } from "../../../apps/desktop/src/main/services/export.ts";
import { title, body, card } from "../../support/article-sample.mjs";
import { withTempDir } from "../../support/fixtures.mjs";

const conflict = { code: "storage.conflict" };
const denied = { code: "gate.denied" };
const key = { chapterId: "ch-001", candidateId: "same" };
const staged = {
  ...key,
  title: "投递",
  body: "她把信递给父亲。",
  review: { verdict: "pass", issues: [], summary: "正文已核对。" },
};
async function book(run) {
  await withTempDir("zz-manuscript-", async (root) => {
    const work = path.join(root, "book");
    await f.createWork(work, { id: "test", title: "信使", grade: "standard" });
    const get = () => f.readCandidate(work, key.chapterId, key.candidateId);
    await run(work, get);
  });
}

test("候选同名换题、元数据变化、放弃后重放与重写均不能采纳", async () =>
  book(async (work, get) => {
    await f.stageCandidateDraft(work, staged);
    const prior = {
      ...key,
      expectedRevision: "",
      expectedCandidateRevision: (await get()).revision,
    };
    await f.stageCandidateDraft(work, { ...staged, title: "退信" });
    await assert.rejects(f.acceptCandidate(work, prior), conflict);
    await assert.rejects(f.rejectCandidate(work, prior), conflict);
    const next = { ...prior, expectedCandidateRevision: (await get()).revision };
    await f.stageCandidateDraft(work, { ...staged, title: "退信", routeSummary: "另一路线" });
    await assert.rejects(f.acceptCandidate(work, next), conflict);
    const fresh = { ...prior, expectedCandidateRevision: (await get()).revision };
    await f.rejectCandidate(work, fresh);
    await assert.rejects(f.rejectCandidate(work, fresh), conflict);
    await assert.rejects(f.acceptCandidate(work, fresh), conflict);
    await assert.rejects(f.stageCandidateDraft(work, staged), conflict);
    assert.deepEqual(await f.listChapters(work), []);
  }));

test("局部采纳只提交合并正文与其收据，不继承原审读或自动改绑试读下章", async () =>
  book(async (work, get) => {
    const old = await f.saveChapter(work, {
      chapterId: key.chapterId,
      title: "出门",
      body: "她走出邮局。",
    });
    await f.stageCandidateDraft(work, staged);
    const candidate = await get();
    const input = {
      ...key,
      expectedRevision: old.meta.revision,
      expectedCandidateRevision: candidate.revision,
      mergedBody: old.body + "\n\n" + candidate.body,
    };
    const next = { chapterId: "ch-002", candidateId: "next" };
    await f.stageCandidateDraft(work, {
      ...next,
      title: "签收",
      body: "父亲已不认得她。",
      derivedFrom: {
        kind: "candidate",
        ...key,
        sourceHash: sha256(candidate.body),
        sourceRevision: candidate.revision,
      },
    });
    await assert.rejects(f.acceptCandidate(work, { ...input, expectedRevision: "" }), conflict);
    const result = await f.acceptCandidate(work, input);
    assert.equal(result.staleDownstreamCandidates.length, 1);
    assert.equal(result.meta.status, "drafted");
    assert.equal(result.meta.editorPass, false);
    assert.equal(result.meta.review, undefined);
    const saved = await f.readChapter(work, key.chapterId);
    assert.equal(saved.body, input.mergedBody);
    const receipt = JSON.parse(
      await fs.readFile(path.join(work, "candidates", key.chapterId, "same.accepted.json"), "utf8"),
    );
    assert.equal(receipt.bodyHash, sha256(saved.body));
    assert.equal(receipt.revision, saved.meta.revision);
    assert.equal(receipt.candidateRevision, candidate.revision);
    assert.equal(receipt.partial, true);
    await assert.rejects(
      f.acceptCandidate(work, { ...input, expectedRevision: saved.meta.revision }),
      conflict,
    );
    await assert.rejects(
      f.acceptCandidate(work, {
        ...next,
        expectedRevision: "",
        expectedCandidateRevision: (await f.readCandidate(work, next.chapterId, next.candidateId))
          .revision,
      }),
      conflict,
    );
  }));

test("候选暂存后上章正文变更拒采，但仅审读定稿不改动正文时允许下章采纳", async () =>
  book(async (work) => {
    const prev = await f.saveChapter(work, {
      chapterId: key.chapterId,
      title: "原题",
      body: "她向北去。",
    });
    const next = { ...staged, chapterId: "ch-002" };
    const source = {
      kind: "drafted",
      chapterId: key.chapterId,
      sourceHash: sha256(prev.body),
      sourceRevision: prev.meta.revision,
    };
    await assert.rejects(
      f.stageCandidateDraft(work, { ...next, derivedFrom: { ...source, sourceHash: undefined } }),
      conflict,
    );
    await f.stageCandidateDraft(work, { ...next, derivedFrom: source });
    const viewed = await f.readCandidate(work, next.chapterId, next.candidateId);
    // 仅审读与定稿不改正文，不应误杀下章待审候选
    const reviewed = await f.reviewChapter(work, {
      chapterId: key.chapterId,
      verdict: "pass",
      expectedRevision: prev.meta.revision,
    });
    const finalized = await f.finalizeChapter(work, {
      chapterId: key.chapterId,
      expectedRevision: reviewed.meta.revision,
    });
    const accepted = await f.acceptCandidate(work, {
      ...next,
      expectedRevision: "",
      expectedCandidateRevision: viewed.revision,
    });
    assert.equal(accepted.meta.id, next.chapterId);

    // 若上章重开并改了正文，则下游新候选必须重新装包
    const reopened = await f.reopenChapter(work, key.chapterId, finalized.meta.revision);
    const next2 = { ...staged, chapterId: "ch-002", candidateId: "cand-2" };
    await f.stageCandidateDraft(work, {
      ...next2,
      derivedFrom: {
        kind: "drafted",
        chapterId: key.chapterId,
        sourceHash: sha256(prev.body),
        sourceRevision: reopened.revision,
      },
    });
    const viewed2 = await f.readCandidate(work, next2.chapterId, next2.candidateId);
    await f.saveChapter(work, {
      chapterId: key.chapterId,
      title: "原题",
      body: "她转向南方。",
      expectedRevision: reopened.revision,
    });
    await assert.rejects(
      f.acceptCandidate(work, {
        ...next2,
        expectedRevision: accepted.meta.revision,
        expectedCandidateRevision: viewed2.revision,
      }),
      conflict,
    );
  }));

test("正式导出不可绕过缺章或空章，预览导出可跳过严格阻塞，空番外不阻断且未分卷章保序", async () =>
  book(async (work) => {
    const copied = [];
    const copy = (extra = {}) =>
      exportTarget(
        { mode: "fanqie", path: work },
        { format: "copy", ...extra },
        { inside: (x) => x },
        { kind: "web", copy: (x) => copied.push(x) },
      );
    await assert.rejects(copy({ strict: false }), denied);
    const add = (i, body) =>
      f.saveChapter(work, { chapterId: "ch-00" + i, title: "投递", body, status: "final" });
    await add(1, "第一封。");
    await add(3, "第三封。");
    // 正式导出（非 preview）即使传 strict: false 也不得绕过缺章
    await assert.rejects(copy({ finalOnly: true, strict: false }), denied);
    // 预览导出可跳过缺章阻塞用于作者预览
    const previewed = await copy({ finalOnly: true, preview: true });
    assert.ok(previewed.content.includes("第一封。"));
    assert.ok(previewed.content.includes("第三封。"));
    await fs.writeFile(
      path.join(work, "plan", "structure.json"),
      JSON.stringify([{ volume: 1, title: "雨", startChapter: 2, endChapter: 2 }]),
    );
    await add(2, "第二封。");
    // 空 extras 文件跳过而不阻断正式导出
    await fs.mkdir(path.join(work, "extras"), { recursive: true });
    await fs.writeFile(path.join(work, "extras", "01-empty.md"), "   \n");
    const payload = await f.assembleBookExport(work, { finalOnly: true, includeExtras: true });
    assert.deepEqual(
      payload.volumes.flatMap((v) => v.chapters.map((c) => c.position)),
      [1, 2, 3],
    );
    assert.equal(payload.extras?.length ?? 0, 0);
    const rows = await f.listChapters(work);
    await assert.rejects(f.loadChaptersBatch(work, [{ ...rows[0], revision: "stale" }]), conflict);
    await add(4, "![插图](file)");
    assert.ok((await f.preflightBookExport(work)).emptyChapterIds.includes("ch-004"));
    await assert.rejects(copy({ finalOnly: true, strict: false }), denied);
    assert.equal(copied.length, 1);
  }));

test("草稿导出以当前文件为准，交稿版不回退；交稿单缺失、篡改后不能幂等报成功", async () =>
  withTempDir("zz-receipt-", async (root) => {
    const { articleDir } = await t.createArticleCommand({
      root,
      genre: "微头条",
      driver: "账本型",
      title: "最初立项题",
    });
    const copied = [];
    const copy = (includeDelivery) =>
      exportTarget(
        { mode: "toutiao", path: articleDir },
        { format: "copy", includeDelivery },
        { inside: (x) => x },
        { kind: "web", copy: (x) => copied.push(x) },
      );
    await fs.writeFile(path.join(articleDir, "card.json"), JSON.stringify(card));
    const initial = await t.readDraftCommand(articleDir);
    const { revision } = await t.saveDraftCommand({
      articleDir,
      title,
      body,
      revision: initial.revision,
    });
    assert.equal((await copy(false)).content, title + "\n\n" + body.trim());
    await assert.rejects(copy(true), denied);
    await t.transitionArticleCommand({ articleDir, to: "待验收" });
    await t.transitionArticleCommand({ articleDir, to: "已验收", expectedRevision: revision });
    const deliver = () =>
      t.deliverArticleCommand({ articleDir, title, body, expectedRevision: revision });
    const { deliveryPath } = await deliver();
    assert.equal((await deliver()).deliveryPath, deliveryPath);
    assert.equal(
      (await copy(true)).content,
      title + "\n\n" + body.trim() + "\n\n" + FIXED_DELIVERY_ENDING,
    );
    await fs.writeFile(deliveryPath, "# 替换题\n\n" + body);
    await assert.rejects(copy(true), conflict);
    await assert.rejects(deliver(), conflict);
    await fs.rename(deliveryPath, deliveryPath + ".bak");
    await assert.rejects(copy(true), { code: "input.not_found" });
    await assert.rejects(deliver(), { code: "input.not_found" });
    assert.equal(copied.length, 2);
  }));

test("金额不能在另一数值内定位；长来源摘录覆盖命中处且不是自动核实", () => {
  const verify = (text) =>
    verifyClaimsAgainstSources("单价12元。", [{ id: "a", hash: "abc", text }]).claims[0];
  for (const text of ["成本112元。", "成本1.12元。", "成本1,012元。"])
    assert.equal(verify(text).status, "unlocated");
  const found = verify("成本112元。" + "很远".repeat(300) + "新价12元。");
  assert.equal(found.reviewRequired, true);
  assert.match(found.evidence, /新价12元/);
});

test("文章根目录缺失可为空，路径非目录不得伪报书架为空", async () =>
  withTempDir("zz-article-list-", async (root) => {
    const file = path.join(root, "article-file");
    assert.deepEqual(await t.listArticleRowsCommand(file), { rows: [] });
    await fs.writeFile(file, "这不是目录。");
    await assert.rejects(t.listArticleRowsCommand(file), { code: "storage.io" });
  }));
