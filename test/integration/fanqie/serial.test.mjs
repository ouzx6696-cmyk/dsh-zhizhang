import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultLockService } from "@zhizhang/core/lock";
import { closeAllIndexDbs } from "@zhizhang/core/index-db";
import { sha256 } from "@zhizhang/core/fs";
import { createWorkLayout } from "../../../packages/fanqie/src/storage/work.ts";
import { stageCandidateDraft } from "../../../packages/fanqie/src/commands/candidate-stage.ts";
import { acceptCandidate } from "../../../packages/fanqie/src/commands/candidate.ts";
import { saveChapter, finalizeChapter } from "../../../packages/fanqie/src/commands/chapter.ts";
import {
  assertSerialCandidate,
  confirmSettlement,
  listSerialArchives,
  prepareSettlement,
  previewSerial,
  readSerial,
  readSerialContext,
  readVolumeHistory,
  runSerial,
  serialImpact,
} from "../../../packages/fanqie/src/serial/index.ts";
import { assembleChapterContext } from "@zhizhang/fanqie";
import { createBibleStore } from "@zhizhang/fanqie/bible";

const input = { runId: "trial", startChapter: 1, endChapter: 2, versions: 2 };
async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "zhizhang-serial-"));
  t.after(async () => {
    closeAllIndexDbs();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  });
  const work = path.join(dir, "book");
  await createWorkLayout(
    work,
    { id: "book", title: "遇见", nowIso: new Date().toISOString() },
    defaultLockService,
  );
  const calls = [];
  async function generate({ chapterId, version, previous, requestId, position, branchId }) {
    calls.push([version, position]);
    const context = await readSerialContext(work, position, branchId);
    assert.equal(context.requestId, requestId);
    assert.deepEqual(context.previous, previous);
    const derivedFrom = previous
      ? {
          kind: previous.candidateId ? "candidate" : "final",
          chapterId: previous.chapterId,
          candidateId: previous.candidateId,
          sourceRevision: previous.revision,
          sourceHash: sha256(previous.body),
        }
      : undefined;
    return stageCandidateDraft(work, {
      chapterId,
      candidateId: requestId,
      derivedFrom,
      title: `第${position}章`,
      body: `第${version}条路上，车夫掀开了帘子。他望着河岸，点了一盏灯。`.repeat(80),
    });
  }
  return { work, calls, generate };
}
async function finalize(work, chapterId) {
  const draft = await saveChapter(work, {
    chapterId,
    title: "择路",
    body: "他折断车辕，马车翻进河里。",
    status: "drafted",
    createOnly: true,
  });
  return finalizeChapter(work, { chapterId, expectedRevision: draft.meta.revision });
}
test("serial isolates versions, resumes the saved candidate after interruption and rejects stale previews", async (t) => {
  const { work, calls, generate } = await setup(t);
  const preview = await previewSerial(work, input);
  const interrupted = await runSerial(
    work,
    { ...input, expectedRevision: preview.revision },
    async (request) => {
      await generate(request);
      throw new Error("断电");
    },
  );
  assert.equal(interrupted.status, "blocked");
  assert.equal(interrupted.pending.chapterId, "ch-001");
  await assert.rejects(
    runSerial(work, { ...input, expectedRevision: preview.revision }, generate),
    /预览/,
  );
  const done = await runSerial(
    work,
    { ...input, expectedRevision: interrupted.revision },
    generate,
  );
  assert.equal(done.status, "completed", done.reason);
  assert.deepEqual(calls, [
    [1, 1],
    [1, 2],
    [2, 1],
    [2, 2],
  ]);
  for (const b of done.branches) {
    assert.equal(b.steps[1].source.candidateId, b.steps[0].candidateId);
    assert.ok(b.steps[0].diagnostics.length);
  }
  const again = await runSerial(work, input, generate);
  assert.equal(again.revision, done.revision);
  assert.equal(calls.length, 4);
  const first = done.branches[0].steps[0];
  await acceptCandidate(work, {
    chapterId: first.chapterId,
    candidateId: first.candidateId,
    expectedCandidateRevision: first.revision,
    expectedRevision: "",
  });
  const next = done.branches[0].steps[1];
  await assertSerialCandidate(work, "trial-v1", next.chapterId, next.candidateId);
  const impacts = await serialImpact(work, "trial");
  assert.deepEqual(
    impacts.map((i) => i.branchId),
    ["trial-v2"],
  );
  assert.deepEqual(impacts[0].affected, ["ch-001", "ch-002"]);
});
test("serial stops on abort, changed source, missing prefix and hard errors", async (t) => {
  const { work, calls, generate } = await setup(t);
  const controller = new AbortController();
  const run = await runSerial(
    work,
    input,
    async (req) => {
      const result = await generate(req);
      controller.abort();
      return result;
    },
    controller.signal,
  );
  assert.equal(run.status, "cancelled");
  const first = run.branches[0].steps[0];
  const file = path.join(work, "candidates", first.chapterId, first.candidateId + ".md");
  await writeFile(file, (await readFile(file, "utf8")) + "改动");
  assert.equal((await runSerial(work, input, generate)).status, "blocked");
  assert.equal(calls.length, 1);
  assert.ok(
    (await previewSerial(work, { ...input, startChapter: 2, runId: "gap" })).blockers.length,
  );
  const hard = await runSerial(work, { ...input, runId: "hard" }, async (req) => ({
    ...(await generate(req)),
    hardErrors: ["硬错误"],
  }));
  assert.equal(hard.status, "blocked");
  assert.equal((await readSerial(work, "hard")).branches[0].steps[0].hardErrors[0], "硬错误");
  assert.equal(calls.length, 2);
});

test("serial resume revalidates the saved context proof against current Bible/settings", async (t) => {
  const { work } = await setup(t);
  const proofInput = { runId: "proof-run", startChapter: 1, endChapter: 1, versions: 1 };
  let generated = 0;
  const generatedBody = "第1条路上，车夫掀开了帘子。他望着河岸，点了一盏灯。".repeat(80);
  const interrupted = await runSerial(work, proofInput, async (request) => {
    generated += 1;
    const sessionId = `serial-${request.runId}-${request.requestId}`;
    const prepared = await assembleChapterContext(
      work,
      { chapterId: request.chapterId, branchId: request.branchId, purpose: "draft" },
      { lock: defaultLockService, sessionId },
    );
    assert.equal(prepared.diagnostics.canStage, true);
    assert.ok(prepared.contextProof);
    await stageCandidateDraft(
      work,
      {
        chapterId: request.chapterId,
        title: "第1章",
        body: generatedBody,
        candidateId: request.requestId,
        derivedFrom: prepared.derivedFrom,
        expectedPlanRevision: prepared.planRevision,
        expectedTargetHash: prepared.targetHash,
        sourceConversationId: sessionId,
        contextProof: prepared.contextProof,
      },
      defaultLockService,
    );
    throw new Error("断电");
  });
  assert.equal(interrupted.status, "blocked");
  assert.equal(generated, 1);

  const store = createBibleStore();
  const pending = await store.propose(
    work,
    [
      {
        type: "entity.upsert",
        entity: {
          id: "e-proof",
          kind: "character",
          name: "顾清",
          aliases: [],
          summary: "已经改过的设定",
          locked: [],
          provenance: { source: "author", at: new Date().toISOString() },
        },
      },
    ],
    { source: "author", at: new Date().toISOString() },
  );
  for (const item of pending) await store.decide(work, item.id, "accept");

  const resumed = await runSerial(work, proofInput, async () => {
    generated += 1;
    throw new Error("不应重新生成");
  });
  assert.equal(resumed.status, "blocked");
  assert.match(resumed.reason ?? "", /候选上下文已失效/);
  assert.equal(generated, 1);
});
test("settlement checks boundaries, saves volume history and invalidates stale archives", async (t) => {
  const { work, generate, calls } = await setup(t);
  const act = { title: "渡河", startChapter: 1, endChapter: 1, goal: "上岸" };
  await writeFile(
    path.join(work, "plan", "structure.json"),
    JSON.stringify([{ ...act, volume: 1, summary: "过河", acts: [act] }]),
  );
  const run = await runSerial(work, input, generate);
  assert.equal(run.status, "blocked");
  assert.equal(calls.length, 1);
  const doc = await finalize(work, "ch-001");
  const args = { scope: "act", endChapter: 1 };
  const volume = { scope: "volume", endChapter: 1 };
  assert.ok((await prepareSettlement(work, volume)).blockers.length);
  const proposal = await prepareSettlement(work, args);
  assert.deepEqual(proposal.blockers, []);
  await assert.rejects(confirmSettlement(work, { ...args, expectedRevision: "stale" }), /结算依据/);
  await confirmSettlement(work, { ...args, expectedRevision: proposal.revision });
  const next = await prepareSettlement(work, volume);
  assert.deepEqual(next.blockers, []);
  const archived = await confirmSettlement(work, { ...volume, expectedRevision: next.revision });
  assert.equal((await readVolumeHistory(work, archived.historyRevision)).meta.id, "book");
  assert.equal((await listSerialArchives(work)).length, 2);
  assert.deepEqual((await readSerialContext(work, 2)).blockers, []);
  const file = path.join(work, "chapters", "ch-001.md");
  await writeFile(file, (await readFile(file, "utf8")).replace(doc.body, "他没有上车。"));
  assert.ok((await readSerialContext(work, 2)).blockers.length);
});
