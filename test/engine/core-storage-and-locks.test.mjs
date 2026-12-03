import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { createFakeModelPort } from "../support/fake-port.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { atomicWrite, sha256 } = await importTs("packages/core/src/fs/index.ts");
const { commitIntent, replayIntents, verifyBeforeHash } = await importTs(
  "packages/core/src/journal/index.ts",
);
const { createLockService } = await importTs("packages/core/src/lock/index.ts");
const { createModelGateway } = await importTs("packages/core/src/model/index.ts");
const { definePipeline, emptyUsage, executePipeline } = await importTs(
  "packages/core/src/pipeline/index.ts",
);
const { obj } = await importTs("packages/core/src/schema/index.ts");
const { createBibleStore } = await importTs("packages/fanqie/src/bible/index.ts");
const desk = await importBundle("test/support/desktop-entry.ts");

const EMPTY_PACKET = { prefix: [], suffix: [], omitted: [], estimate: 0 };

function makeRunRecord(id, kind, target, request, nowIso) {
  return {
    format: FORMAT_VERSION,
    id,
    kind,
    target,
    request,
    state: "running",
    stateHistory: [{ to: "running", reason: "start", at: nowIso }],
    steps: [],
    usage: emptyUsage(),
    created: nowIso,
    updated: nowIso,
  };
}

test("LockService supports re-entrant write locks, key serialization, leases, and stale lock cleanup", async () => {
  await withTempDir("zhizhang-lock-", async (dir) => {
    const clock = createFakeClock();
    const lock = createLockService(clock);
    const resource = { kind: "work", path: path.join(dir, "novel") };

    const result = await lock.write(resource, async () =>
      lock.write(resource, async () => "reentrant-ok"),
    );
    assert.equal(result, "reentrant-ok");

    await fs.mkdir(path.join(dir, ".zhizhang-lock-work-novel"), { recursive: true });
    await assert.rejects(
      () => lock.write(resource, async () => "never", { wait: 150 }),
      (err) => isAppError(err, "storage.locked"),
    );

    const otherKind = await lock.write(
      { kind: "article", path: path.join(dir, "novel") },
      async () => "isolated-ok",
    );
    assert.equal(otherKind, "isolated-ok");
  });

  const lock = createLockService(createFakeClock());
  const order = [];
  const p1 = lock
    .serial("work-1", async () => {
      order.push("1-start");
      await Promise.resolve();
      order.push("1-end");
      throw new Error("boom");
    })
    .catch(() => "caught");
  const p2 = lock.serial("work-1", async () => {
    order.push("2");
    return "ok";
  });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1, r2], ["caught", "ok"]);
  assert.deepEqual(order, ["1-start", "1-end", "2"]);

  await withTempDir("zhizhang-stale-", async (dir) => {
    const clock = createFakeClock();
    const svc = createLockService(clock);
    const lease = await svc.lease(dir);
    assert.equal(lease.root, dir);
    await assert.rejects(svc.lease(dir), (err) => isAppError(err, "storage.locked"));
    const replacement = await svc.lease(dir, lease.owner);
    await lease.release();
    const owner = JSON.parse(await fs.readFile(path.join(dir, ".zhizhang", "lease.json"), "utf8"));
    assert.equal(owner.owner, replacement.owner);
    await replacement.release();

    const staleDir = path.join(dir, ".zhizhang-lock-work");
    await fs.mkdir(staleDir, { recursive: true });
    await fs.writeFile(
      path.join(staleDir, "owner.json"),
      JSON.stringify({
        owner: `${os.hostname()}:999999`,
        pid: 999999,
        host: os.hostname(),
        acquiredAt: clock.iso(),
      }),
      "utf8",
    );
    const stale = await svc.inspectStale(dir);
    assert.equal(stale.length, 1);
    await assert.rejects(
      () => svc.clearStale(stale[0], { confirmedByAuthor: false, at: clock.iso() }, [dir]),
      (err) => isAppError(err, "gate.denied"),
    );
    await svc.clearStale(stale[0], { confirmedByAuthor: true, at: clock.iso() }, [dir]);
    assert.deepEqual(await svc.inspectStale(dir), []);
  });
});

test("atomicWrite, commitIntent, and replayIntents enforce conflict checks and sandbox isolation", async () => {
  await withTempDir("zhizhang-intent-", async (dir) => {
    const lock = createLockService(createFakeClock());
    const nested = path.join(dir, "nested", "chapter.md");
    await atomicWrite(nested, "第一章内容");
    assert.equal(await fs.readFile(nested, "utf8"), "第一章内容");
    assert.deepEqual(await fs.readdir(path.dirname(nested)), ["chapter.md"]);

    const journalDir = path.join(dir, "journal");
    const target = path.join(dir, "ch01.md");
    await atomicWrite(target, "v1");
    const beforeHash = sha256("v1");
    assert.equal(await verifyBeforeHash(target, beforeHash), true);

    await commitIntent(
      journalDir,
      {
        format: "zhizhang/3.0",
        id: "intent-1",
        writes: [{ path: target, beforeHash, after: "v2" }],
        meta: { op: "save" },
      },
      lock,
      { kind: "work", path: dir },
    );
    assert.equal(await fs.readFile(target, "utf8"), "v2");
    assert.deepEqual(await fs.readdir(journalDir), []);

    await assert.rejects(
      () =>
        commitIntent(
          journalDir,
          {
            format: "zhizhang/3.0",
            id: "intent-stale",
            writes: [{ path: target, beforeHash, after: "v3" }],
            meta: {},
          },
          lock,
          { kind: "work", path: dir },
        ),
      (err) => isAppError(err, "storage.conflict"),
    );
    assert.equal(await fs.readFile(target, "utf8"), "v2");
  });

  await withTempDir("zhizhang-replay-", async (dir) => {
    const outsideFile = path.join(os.tmpdir(), `zz-escape-${Date.now()}.md`);
    try {
      const lock = createLockService(createFakeClock());
      const journalDir = path.join(dir, "journal");
      await fs.mkdir(journalDir, { recursive: true });

      const safeFile = path.join(dir, "safe.md");
      await atomicWrite(safeFile, "old");
      await atomicWrite(
        path.join(journalDir, "ok.json"),
        JSON.stringify({
          format: "zhizhang/3.0",
          id: "ok",
          writes: [{ path: safeFile, beforeHash: sha256("old"), after: "new" }],
          meta: {},
        }),
      );
      const conflictFile = path.join(dir, "conflict.md");
      await atomicWrite(conflictFile, "edited-externally");
      await atomicWrite(
        path.join(journalDir, "bad.json"),
        JSON.stringify({
          format: "zhizhang/3.0",
          id: "bad",
          writes: [{ path: conflictFile, beforeHash: sha256("original"), after: "new" }],
          meta: {},
        }),
      );
      await atomicWrite(
        path.join(journalDir, "escape.json"),
        JSON.stringify({
          format: "zhizhang/3.0",
          id: "escape",
          writes: [{ path: outsideFile, beforeHash: null, after: "pwned" }],
          meta: {},
        }),
      );

      const res = await replayIntents(journalDir, {
        allowedRoots: [dir],
        lock,
        resource: { kind: "work", path: dir },
      });
      assert.deepEqual(res.resumed, ["ok"]);
      assert.deepEqual(res.conflicts.sort(), ["bad", "escape"]);
      assert.equal(await fs.readFile(safeFile, "utf8"), "new");
      await assert.rejects(() => fs.access(outsideFile));
    } finally {
      await fs.rm(outsideFile, { force: true });
    }
  });
});

test("FakeClock and FakeModelPort drive deterministic streaming and AbortSignal handling", async () => {
  const clock = createFakeClock(1000, { autoAdvance: false });
  let woke = false;
  const sleeping = clock.sleep(500).then(() => {
    woke = true;
  });
  await Promise.resolve();
  assert.equal(woke, false);
  clock.advance(500);
  await sleeping;
  assert.equal(woke, true);

  const port = createFakeModelPort([
    { chunks: ["第一段", "第二段"], usage: { input: 10, cachedInput: 2, output: 6 }, cost: 0.01 },
  ]);
  const events = [];
  const ac = new AbortController();
  const ans = await port.stream(
    { connection: "default", model: "test-model", system: "s", user: "u" },
    ac.signal,
    (e) => events.push(e),
  );
  assert.equal(ans.text, "第一段第二段");
  assert.equal(events.length, 3);

  ac.abort();
  await assert.rejects(
    () =>
      port.stream(
        { connection: "default", model: "default", system: "s", user: "u" },
        ac.signal,
        () => {},
      ),
    { name: "AbortError" },
  );
});

test("StageRunner fanOut, BibleStore atomic decide, and createRpcHandlers work cleanly", async () => {
  await withTempDir("zhizhang-fanout-", async (dir) => {
    const clock = createFakeClock();
    const port = createFakeModelPort([{ text: "分支A" }, { text: "分支B" }, { text: "分支C" }]);
    const gateway = createModelGateway(
      port,
      {
        globalConcurrency: 4,
        perRunConcurrency: 4,
        roles: { writer: { connection: "c1", model: "m1" } },
      },
      clock,
    );
    const events = [];
    const persisted = [];

    const pipeline = definePipeline({
      kind: "test.fanout",
      request: obj({}),
      async context(target, req, env) {
        return {
          runId: "run-fanout-1",
          target,
          request: req,
          state: { outputs: [] },
          clock: env.clock ?? clock,
          lock: env.lock ?? createLockService(clock),
        };
      },
      async run(runner, ctx) {
        ctx.state.outputs = await runner.fanOut(
          {
            id: "draft",
            title: "多路起稿",
            role: "writer",
            input: () => ({}),
            shape: "纯文本",
            format: "text",
            parse: (raw) => raw.trim(),
            fanOut: { count: () => 3 },
          },
          EMPTY_PACKET,
        );
        return ctx.state.outputs;
      },
      async deliver(res, ctx) {
        return {
          runId: ctx.runId,
          deliveredPaths: [],
          contentHash: "hash",
          summary: `${res.length}`,
        };
      },
    });
    const target = { mode: "fanqie", path: dir };
    const ctx = await pipeline.context(target, {}, { clock });
    const finalRecord = await executePipeline(
      pipeline,
      makeRunRecord(ctx.runId, pipeline.kind, target, {}, clock.iso()),
      ctx,
      gateway,
      clock,
      new AbortController().signal,
      {
        onPersist: async (rec) => {
          persisted.push(rec.steps.length);
        },
        onEvent: (ev) => {
          events.push(ev);
        },
      },
    );
    assert.equal(finalRecord.state, "awaiting-author");
    assert.deepEqual(finalRecord.steps.map((s) => s.id).sort(), ["draft-0", "draft-1", "draft-2"]);
    assert.ok(persisted.includes(3));
  });

  await withTempDir("zhizhang-bible-commit-", async (dir) => {
    const clock = createFakeClock();
    const store = createBibleStore(createLockService(clock), clock);
    const added = await store.propose(
      dir,
      [
        {
          type: "entity.upsert",
          entity: {
            id: "e-hero",
            kind: "character",
            name: "苏晚",
            aliases: [],
            summary: "药铺学徒",
            locked: [],
            provenance: { source: "author", at: clock.iso() },
          },
        },
      ],
      { source: "author", at: clock.iso() },
    );
    await store.decide(dir, added[0].id, "accept");
    assert.equal((await store.read(dir)).entities[0].name, "苏晚");
    assert.deepEqual(await fs.readdir(path.join(dir, ".journal")), []);
  });

  await withTempDir("zhizhang-rpc-", async (dir) => {
    let readonly = true;
    const clock = createFakeClock();
    const insideCalls = [];
    const openedExternal = [];
    const openedPaths = [];
    const rpc = desk.createRpcHandlers({
      version: desk.APP_VERSION,
      clock,
      host: {
        platform: "web",
        pickFolder: async () => null,
        pickTextFile: async () => null,
        saveFile: async () => null,
        openExternal: async (url) => {
          openedExternal.push(url);
        },
        openPath: async (p) => {
          openedPaths.push(p);
        },
        revealPath: async () => {},
        copyText: () => {},
      },
      emit: () => {},
      config: {
        publicSettings: () => desk.DEFAULT_SETTINGS,
        issue: () => undefined,
        savePatch: async () => desk.DEFAULT_SETTINGS,
        reset: async () => desk.DEFAULT_SETTINGS,
        saveModels: async () => desk.DEFAULT_SETTINGS,
      },
      workspace: {
        status: () => ({
          root: dir,
          readonly,
          roots: {
            fanqie: path.join(dir, "长篇"),
            toutiao: path.join(dir, "头条"),
            library: path.join(dir, "拆书库"),
          },
          problems: [],
        }),
        assertWritable() {
          if (readonly) throw new desk.AppError("storage.locked", "只读模式");
        },
        assertInside(p) {
          insideCalls.push(p);
          return p;
        },
        close: async () => {},
      },
      openWorkspace: async () => ({
        root: dir,
        readonly,
        roots: { fanqie: dir, toutiao: dir, library: dir },
        problems: [],
      }),
      workflow: {
        start: async () => ({ target: { mode: "fanqie", path: dir }, runId: "r1" }),
        control: async () => {},
        decide: async () => {},
        get: async () => undefined,
        history: async () => [],
        running: () => [],
      },
      sessions: {
        view: async () => ({
          conversationId: "c1",
          messages: [],
          running: false,
          streaming: "",
          usage: { tokens: 0, window: 64000, percent: 0 },
        }),
        send: async () => {},
        stop: async () => {},
        list: async () => [],
        newConversation: async () => "c2",
        usage: async () => ({ tokens: 0, window: 64000, percent: 0 }),
        compact: async () => ({ before: 0, after: 0 }),
        running: () => [],
      },
      models: { test: async () => ({ ok: true, latencyMs: 1 }), catalog: async () => [] },
      storage: {
        inspect: async () => ({ locks: [], intents: [] }),
        clearLocks: async () => 0,
        replayIntents: async () => ({ replayed: 0, conflicts: [] }),
      },
      commands: {
        lock: createLockService(clock),
        clock,
        inside: (p) => p,
        profiles: { builtin: () => "", userDir: dir },
        workflow: { start: async () => ({ target: { mode: "fanqie", path: dir }, runId: "r1" }) },
      },
      backup: {
        start: async () => ({ file: "/tmp/b.zip", sha256: "abc", files: 1 }),
        cancel: () => {},
      },
      diagnostics: async () => {},
      updates: () => ({ status: "idle", current: desk.APP_VERSION }),
      learning: async () => ({
        mode: "fanqie",
        recent: [],
        profile: { id: "default", name: "默认", builtin: true, mode: "fanqie" },
      }),
    });

    const stateReply = await rpc.invoke("app.state", []);
    assert.equal(stateReply.ok, true);
    const blockedReply = await rpc.invoke("workbench.call", [
      { command: "fanqie.chapter.save", input: {} },
    ]);
    assert.equal(blockedReply.error.code, "storage.locked");

    readonly = false;
    await rpc.invoke("workflow.history", [{ mode: "fanqie", path: dir }]);
    assert.ok(insideCalls.includes(dir), "workflow.history 应执行 assertInside 检查");
    const listReply = await rpc.invoke("workbench.call", [
      { command: "fanqie.chapter.list", input: { work: dir } },
    ]);
    assert.deepEqual(listReply.value.rows, []);

    // 安全通道验证：app.openExternal 仅放行 https/http，app.openPath 校验工作区边界，workspace.takeOver 透传
    const badExternal = await rpc.invoke("app.openExternal", ["javascript:alert(1)"]);
    assert.equal(badExternal.ok, false);
    assert.equal(badExternal.error.code, "input.invalid");
    const badFileExternal = await rpc.invoke("app.openExternal", ["file:///etc/passwd"]);
    assert.equal(badFileExternal.ok, false);
    const okExternal = await rpc.invoke("app.openExternal", ["https://example.com"]);
    assert.equal(okExternal.ok, true);
    assert.deepEqual(openedExternal, ["https://example.com/"]);

    const openPathReply = await rpc.invoke("app.openPath", [dir]);
    assert.equal(openPathReply.ok, true);
    assert.deepEqual(openedPaths, [dir]);
    assert.ok(insideCalls.filter((p) => p === dir).length >= 2);
  });
});
