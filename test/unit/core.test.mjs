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

const { AppError, CODES, classify, isAppError, serializeError } = await importTs(
  "packages/core/src/errors/index.ts",
);
const { assertRevisionMatch, contentRevision, isEnoent, sha256 } = await importTs(
  "packages/core/src/fs/index.ts",
);
const { makeIntentWrite } = await importTs("packages/core/src/journal/index.ts");
const { clearStaleLock, createLockService, inspectStaleLocks } = await importTs(
  "packages/core/src/lock/index.ts",
);
const { createReadMethodTool, invalidateProfileCache, loadProfile, methodFor } = await importTs(
  "packages/core/src/methods/index.ts",
);
const { createModelGateway } = await importTs("packages/core/src/model/index.ts");
const corePipeline = await importTs("packages/core/src/pipeline/index.ts");
const { emptyUsage, executePipeline } = corePipeline;
const { arr, bool, desc, int, isRecord, lit, num, nullable, obj, opt, record, str, toJsonSchema } =
  await importTs("packages/core/src/schema/index.ts");
const { clipText, extractCjkCore, hasNormalizedQuote, locateQuote, normalizeQuoteWhitespace } =
  await importTs("packages/core/src/text/index.ts");
const { defineTool } = await importTs("packages/core/src/tool/index.ts");
const { assertInsideWorkspace, assertWorkspaceWritable } = await importTs(
  "packages/core/src/tool/gates.ts",
);
const { COMMAND_POLICY, parseCommandInput } = await importTs(
  "packages/workbench/src/contract/index.ts",
);
const desk = await importBundle("test/support/desktop-entry.ts");

const ROOT = process.cwd();

function makeRunRecord(id, kind, now = "2026-01-01T00:00:00.000Z") {
  return {
    format: 1,
    id,
    kind,
    target: { mode: "fanqie", path: "/tmp/w" },
    request: {},
    state: "running",
    stateHistory: [{ state: "running", at: now }],
    steps: [],
    usage: emptyUsage(),
    created: now,
    updated: now,
  };
}

test("Token 预算拦截模块已完全移除（无 budget.* 错误码与 createEstimator）", () => {
  assert.equal("budget.tokens" in CODES, false);
  assert.equal("budget.money" in CODES, false);
  assert.equal("createEstimator" in corePipeline, false);
});

test("AppError preserves code, message, data, and spec", () => {
  const err = new AppError("model.context_overflow", "token exhausted", { used: 100 });
  assert.equal(err.name, "AppError");
  assert.equal(err.code, "model.context_overflow");
  assert.deepEqual(err.data, { used: 100 });
  assert.deepEqual(err.spec, CODES["model.context_overflow"]);
  assert.equal(isAppError(err), true);
  assert.equal(isAppError(err, "model.context_overflow"), true);
  assert.equal(isAppError(err, "model.auth"), false);
  assert.deepEqual(serializeError(err), {
    code: "model.context_overflow",
    message: "token exhausted",
    data: { used: 100 },
  });
});

test("classify maps AbortError, errno codes, HTTP statuses, and provider hints", () => {
  const existing = new AppError("gate.denied", "denied");
  assert.equal(classify(existing), existing);

  const aborted = classify(Object.assign(new Error("aborted"), { name: "AbortError" }));
  assert.equal(aborted.code, "run.stopped");

  assert.equal(classify({ code: "ENOENT", message: "missing" }).code, "input.not_found");
  assert.equal(classify({ code: "EBUSY", message: "busy" }).code, "storage.locked");
  assert.equal(classify({ code: "EACCES", message: "perm" }).code, "storage.io");
  assert.equal(classify({ code: "ECONNREFUSED", message: "refused" }).code, "network.proxy");
  assert.equal(classify({ code: "ETIMEDOUT", message: "timeout" }).code, "model.unavailable");

  assert.equal(classify({ status: 401, message: "unauth" }).code, "model.auth");
  assert.equal(classify({ status: 402, message: "pay" }).code, "model.balance");
  assert.equal(classify({ status: 413, message: "large" }).code, "model.context_overflow");
  assert.equal(classify({ statusCode: 429, message: "limit" }).code, "model.rate_limited");
  assert.equal(classify({ status: 503, message: "down" }).code, "model.unavailable");

  assert.equal(classify(new Error("boom"), { provider: true }).code, "model.unavailable");
  assert.equal(classify("raw string").code, "internal");
});

test("core/text locateQuote verifies exact, partial, and unverified CJK quotes with line numbers", () => {
  const source = [
    "第一章 夜雨药铺",
    "林渊推开木门，檐下雨线顺着青砖砸进门槛。",
    "柜台后的账房先生连头都没抬，只冷笑一声。",
    "“这枚青铜铃，你若拿不出三百灵石，今夜便别想走出这条街。”",
  ].join("\n");

  const exact = locateQuote(source, "林渊推开木门，檐下雨线顺着青砖砸进门槛");
  assert.equal(exact.status, "verified");
  assert.equal(exact.sourceLine, 2);
  assert.equal(exact.overlap, 1);

  const partial = locateQuote(source, "这枚青铜铃，你若拿不出三百灵石，今夜休想离开");
  assert.equal(partial.status, "partial");
  assert.equal(partial.sourceLine, 4);
  assert.ok(partial.overlap >= 0.5 && partial.overlap < 1);

  const missing = locateQuote(source, "天外飞仙御剑而来斩断千丈瀑布");
  assert.equal(missing.status, "unverified");
  assert.equal(missing.overlap, 0);

  const tooShort = locateQuote(source, "短句");
  assert.equal(tooShort.status, "unverified");
  assert.equal(extractCjkCore("A1，青铜铃！"), "青铜铃");
});

test("core/text normalizeQuoteWhitespace, hasNormalizedQuote, and clipText behave deterministically", () => {
  const norm = normalizeQuoteWhitespace("  第一句\n\t  第二句   第三句  ");
  assert.equal(norm, "第一句 第二句 第三句");
  assert.equal(hasNormalizedQuote(norm, "第一句   第二句"), true);
  assert.equal(hasNormalizedQuote(norm, "不存在的片段"), false);
  assert.equal(hasNormalizedQuote(norm, "   "), false);

  assert.deepEqual(clipText("abcdef", 4), { text: "abcd", truncated: true });
  assert.deepEqual(clipText("abcd", 4), { text: "abcd", truncated: false });
});

test("core/fs contentRevision and assertRevisionMatch enforce optimistic concurrency", () => {
  const rev8 = contentRevision("正文内容", { prefix: "rev-", length: 8 });
  assert.match(rev8, /^rev-[0-9a-f]{8}$/);
  assert.equal(rev8, contentRevision("正文内容", { prefix: "rev-", length: 8 }));

  const rev12 = contentRevision("正文内容");
  assert.match(rev12, /^[0-9a-f]{12}$/);

  assert.doesNotThrow(() => assertRevisionMatch(undefined, rev8, "conflict"));
  assert.doesNotThrow(() => assertRevisionMatch("", rev8, "conflict"));
  assert.doesNotThrow(() => assertRevisionMatch(rev8, rev8, "conflict"));

  assert.throws(
    () => assertRevisionMatch("rev-00000000", rev8, "版本已变更"),
    (err) => isAppError(err, "storage.conflict"),
  );
  assert.throws(
    () => assertRevisionMatch("", rev12, "首次版本冲突", { allowEmptyExpected: true }),
    (err) => isAppError(err, "storage.conflict"),
  );
});

test("core/methods createReadMethodTool resolves aliases, pace variants, and errors", async () => {
  const tool = createReadMethodTool({
    name: "test_read_method",
    description: "测试读取方法",
    mode: "fanqie",
    stageDescription: "阶段简称",
    stageAliases: { draft: "fanqie.chapter.draft" },
    allowPaceParam: true,
    includeProfileInResult: true,
    resolveProfileId: () => "default",
    resolvePace: (req) => req ?? "fast",
  });

  const ctx = {
    role: "assistant",
    profileRoots: { builtinDir: path.join(ROOT, "packages/fanqie/profiles") },
  };
  const out = await tool.run({ stage: "draft" }, ctx);
  assert.equal(out.profile, "default");
  assert.equal(out.stage, "fanqie.chapter.draft");
  assert.equal(out.pace, "fast");
  assert.ok(out.text.length > 100);
  assert.deepEqual(out.omitted, []);

  await assert.rejects(
    () => tool.run({ stage: "unknown.stage" }, ctx),
    (err) => isAppError(err, "input.not_found"),
  );
});

test("workbench/contract single-source COMMAND_POLICY and parseCommandInput stay synchronized", () => {
  const commands = Object.keys(COMMAND_POLICY);
  assert.equal(commands.length, 57);

  const parsed = parseCommandInput("fanqie.chapter.save", {
    work: "/tmp/work",
    chapter: "ch-001",
    base: "rev-12345678",
    body: "测试正文",
  });
  assert.equal(parsed.work, "/tmp/work");
  assert.equal(parsed.title, undefined);
  assert.equal("title" in parsed, false);

  assert.throws(
    () => parseCommandInput("fanqie.chapter.save", { work: "/tmp/work" }),
    (err) => isAppError(err, "input.invalid"),
  );
});

test("inspectStaleLocks 与 clearStaleLock 可识别并安全清理孤立空锁，且校验 allowedRoots", async () => {
  await withTempDir("zhizhang-orphan-lock-", async (dir) => {
    const lockDir = path.join(dir, ".zhizhang-lock-work-book1");
    await fs.mkdir(lockDir);

    const withinGrace = await inspectStaleLocks(dir);
    assert.equal(withinGrace.length, 0);

    const orphans = await inspectStaleLocks(dir, { orphanGraceMs: 0 });
    assert.equal(orphans.length, 1);
    assert.equal(orphans[0].orphan, true);
    assert.equal(orphans[0].pid, 0);

    await assert.rejects(
      () =>
        clearStaleLock(orphans[0], { confirmedByAuthor: true, at: "2026-01-01T00:00:00.000Z" }, [
          path.join(dir, "other"),
        ]),
      (err) => isAppError(err, "input.invalid"),
    );

    await clearStaleLock(orphans[0], { confirmedByAuthor: true, at: "2026-01-01T00:00:00.000Z" }, [
      dir,
    ]);
    await assert.rejects(() => fs.stat(lockDir));

    await fs.mkdir(lockDir);
    await fs.writeFile(
      path.join(lockDir, "owner.json"),
      JSON.stringify({
        owner: `${os.hostname()}:${process.pid}`,
        pid: process.pid,
        host: os.hostname(),
        acquiredAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );
    await assert.rejects(
      () =>
        clearStaleLock(orphans[0], { confirmedByAuthor: true, at: "2026-01-01T00:00:00.000Z" }, [
          dir,
        ]),
      (err) => err?.code === "storage.locked",
    );
  });
});

test("StorageHealth 可扫描并清理位于工作区父目录的残留工作区租约写锁", async () => {
  await withTempDir("zhizhang-health-parent-", async (parentDir) => {
    const wsRoot = path.join(parentDir, "my-workspace");
    const fanqieRoot = path.join(wsRoot, "长篇");
    const toutiaoRoot = path.join(wsRoot, "头条");
    const libraryRoot = path.join(wsRoot, "拆书库");
    await fs.mkdir(fanqieRoot, { recursive: true });
    await fs.mkdir(toutiaoRoot, { recursive: true });
    await fs.mkdir(libraryRoot, { recursive: true });

    const staleLeaseLock = path.join(parentDir, ".zhizhang-lock-work-my-workspace");
    await fs.mkdir(staleLeaseLock);
    await fs.writeFile(
      path.join(staleLeaseLock, "owner.json"),
      JSON.stringify({
        owner: `${os.hostname()}:999999`,
        pid: 999999,
        host: os.hostname(),
        acquiredAt: "2026-01-01T00:00:00.000Z",
      }),
      "utf8",
    );

    const clock = createFakeClock();
    const health = desk.createStorageHealth({
      locks: createLockService(clock),
      runs: { listAll: async () => [] },
      clock,
      workspace: () => ({
        root: wsRoot,
        configured: true,
        readonly: false,
        roots: { fanqie: fanqieRoot, toutiao: toutiaoRoot, library: libraryRoot },
      }),
      cancelRun: async () => undefined,
    });

    const before = await health.inspect();
    assert.ok(before.staleLocks.some((l) => l.lockDir === staleLeaseLock));

    const after = await health.recover({ kind: "clear-lock", lockDir: staleLeaseLock });
    assert.equal(after.staleLocks.length, 0);
    await assert.rejects(() => fs.stat(staleLeaseLock));
  });
});

test("core 公共基元 isRecord / isEnoent / makeIntentWrite 行为一致", async () => {
  assert.equal(isRecord({ a: 1 }), true);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord([1, 2]), false);
  assert.equal(isRecord("str"), false);

  assert.equal(isEnoent(Object.assign(new Error("missing"), { code: "ENOENT" })), true);
  assert.equal(isEnoent(Object.assign(new Error("denied"), { code: "EACCES" })), false);
  assert.equal(isEnoent(null), false);

  await withTempDir("zhizhang-intent-helper-", async (dir) => {
    const file = path.join(dir, "sample.json");
    const created = await makeIntentWrite(file, '{"v":1}');
    assert.equal(created.path, file);
    assert.equal(created.beforeHash, null);
    assert.equal(created.after, '{"v":1}');

    await fs.writeFile(file, '{"v":1}', "utf8");
    const updated = await makeIntentWrite(file, '{"v":2}');
    assert.equal(updated.beforeHash, sha256('{"v":1}'));
    assert.equal(updated.after, '{"v":2}');
  });
});

test("toJsonSchema 导出基本类型、可选字段、nullable、枚举与说明，defineTool 自动附带 jsonSchema", () => {
  const ParamsSchema = obj({
    chapterId: desc(str({ min: 1 }), "章节编号"),
    limit: opt(desc(int({ min: 1, max: 50 }), "最大条数")),
    mode: lit("fast", "full"),
    score: nullable(num()),
    tags: arr(str()),
    flags: record(bool),
  });

  const schema = toJsonSchema(ParamsSchema);
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["chapterId", "mode", "score", "tags", "flags"]);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.properties.chapterId, {
    type: "string",
    minLength: 1,
    description: "章节编号",
  });
  assert.deepEqual(schema.properties.limit, {
    type: "integer",
    minimum: 1,
    maximum: 50,
    description: "最大条数",
  });
  assert.deepEqual(schema.properties.mode, { type: "string", enum: ["fast", "full"] });
  assert.deepEqual(schema.properties.score, { anyOf: [{ type: "number" }, { type: "null" }] });
  assert.deepEqual(schema.properties.tags, { type: "array", items: { type: "string" } });
  assert.deepEqual(schema.properties.flags, {
    type: "object",
    additionalProperties: { type: "boolean" },
  });

  const tool = defineTool({
    name: "sample_tool",
    description: "示例工具",
    roles: ["assistant"],
    params: ParamsSchema,
    run: async () => ({ ok: true }),
  });
  assert.deepEqual(tool.jsonSchema, schema);
});

test("methodFor 支持带 when 条件的动态赛道路由与边界截断，loadProfile 支持缓存失效", async () => {
  const inlineProfile = {
    id: "default",
    name: "默认",
    mode: "toutiao",
    hash: "h0",
    files: {
      "base.md": "通用原则",
      "news.md": "新闻赛道指南",
      "story.md": "故事赛道指南",
      "micro.md": "微头条指南",
      "doc.md":
        "第一段完整内容用于测试边界。\n\n第二段完整内容用于验证不拦腰截断。\n\n第三段很长很长超出预算。",
    },
    stageMap: {
      "toutiao.article.draft": {
        take: [
          { file: "base.md" },
          { file: "news.md", when: { draftTrack: "news" } },
          { file: "story.md", when: { draftTrack: "story" } },
          { file: "micro.md", when: { draftTrack: "micro" } },
        ],
      },
      s1: { take: [{ file: "doc.md", maxChars: 38 }] },
    },
  };

  assert.equal(
    methodFor(inlineProfile, "toutiao.article.draft", { draftTrack: "story" }).text,
    "通用原则\n\n故事赛道指南",
  );
  assert.equal(
    methodFor(inlineProfile, "toutiao.article.draft", { draftTrack: "micro" }).text,
    "通用原则\n\n微头条指南",
  );
  assert.equal(methodFor(inlineProfile, "toutiao.article.draft", {}).text, "通用原则");

  const truncated = methodFor(inlineProfile, "s1");
  assert.equal(
    truncated.text,
    "第一段完整内容用于测试边界。\n\n第二段完整内容用于验证不拦腰截断。",
  );
  assert.deepEqual(truncated.omitted, ["doc.md(truncated)"]);

  await withTempDir("zhizhang-profile-cache-", async (dir) => {
    const profileDir = path.join(dir, "default");
    await fs.mkdir(profileDir, { recursive: true });
    await fs.writeFile(
      path.join(profileDir, "profile.json"),
      JSON.stringify({ name: "缓存测试" }),
      "utf8",
    );
    await fs.writeFile(
      path.join(profileDir, "stage-map.json"),
      JSON.stringify({ draft: { take: [{ file: "guide.md" }] } }),
      "utf8",
    );
    await fs.writeFile(path.join(profileDir, "guide.md"), "# 指南\n初版规则", "utf8");

    const first = await loadProfile("fanqie", "default", { builtinDir: dir });
    const second = await loadProfile("fanqie", "default", { builtinDir: dir });
    assert.deepEqual(second, first);
    assert.notEqual(second, first);
    first.files["guide.md"] = "tampered";
    assert.equal(
      (await loadProfile("fanqie", "default", { builtinDir: dir })).files["guide.md"],
      second.files["guide.md"],
    );

    await fs.writeFile(
      path.join(profileDir, "guide.md"),
      "# 指南\n更新后的新版核心规则内容",
      "utf8",
    );
    const third = await loadProfile("fanqie", "default", { builtinDir: dir });
    assert.notEqual(third.hash, second.hash);
    assert.ok(methodFor(third, "draft").text.includes("更新后的新版核心规则内容"));

    invalidateProfileCache("fanqie", "default");
    const fourth = await loadProfile("fanqie", "default", { builtinDir: dir });
    assert.deepEqual(fourth, third);
  });
});

test("executePipeline 支持 stop(cancelled)、重试用量累加、stage.delta 与 fanOutEntries", async () => {
  const clock = createFakeClock(1_700_000_000_000);

  // 1. stop(cancelled) priority over transient error
  const ac = new AbortController();
  const stopRec = makeRunRecord("r-stop", "test.stop", clock.iso());
  const stopOut = await executePipeline(
    {
      kind: "test.stop",
      request: (v) => v,
      context: async (target, req) => ({ runId: "r-stop", target, request: req, state: {} }),
      async run() {
        ac.abort("cancelled");
        throw new AppError("network.timeout", "连接超时");
      },
      async deliver() {
        return { runId: "r-stop", deliveredPaths: [], contentHash: "h", summary: "" };
      },
      async recover() {
        return "resume";
      },
    },
    stopRec,
    { runId: "r-stop", target: stopRec.target, request: {}, state: {} },
    { run: async () => ({ text: "", usage: { input: 0, cachedInput: 0, output: 0 }, cost: 0 }) },
    clock,
    ac.signal,
  );
  assert.equal(stopOut.state, "cancelled");

  // 2. retry + stage.delta + fanOutEntries returning branchIndex
  const port = createFakeModelPort([
    { text: "bad", usage: { input: 10, cachedInput: 0, output: 5 }, cost: 1 },
    { text: '{"body":"正文"}', usage: { input: 10, cachedInput: 0, output: 5 }, cost: 1 },
    { text: "第一句。第二句。" },
    { text: "分支B-1" },
    { text: "分支B-2" },
  ]);
  const gateway = createModelGateway(
    port,
    {
      globalConcurrency: 2,
      perRunConcurrency: 2,
      roles: { writer: { connection: "c", model: "m" } },
    },
    clock,
  );
  const events = [];
  const def = {
    async run(runner) {
      const stageOut = await runner.stage(
        {
          id: "draft",
          role: "writer",
          input: () => "起稿",
          parse(raw) {
            if (raw === "bad") throw new AppError("model.output_invalid", "输出无效");
            return JSON.parse(raw);
          },
        },
        { prefix: [], suffix: [], omitted: [], estimate: 0 },
      );
      const streamOut = await runner.stage(
        {
          id: "stream",
          role: "writer",
          input: () => "写一段",
          parse: (raw) => raw,
        },
        { prefix: [], suffix: [], omitted: [], estimate: 0 },
      );
      const entries = await runner.fanOutEntries(
        {
          id: "routes",
          role: "writer",
          fanOut: { count: () => 2, allowPartial: true },
          input: (_ctx, branchIndex) => `route:${branchIndex}`,
          parse: (raw) => raw.trim(),
        },
        { prefix: [], suffix: [], omitted: [], estimate: 0 },
      );
      return { stageOut, streamOut, entries };
    },
    async deliver(res) {
      assert.deepEqual(res.stageOut, { body: "正文" });
      assert.equal(res.streamOut, "第一句。第二句。");
      assert.deepEqual(res.entries, [
        { branchIndex: 0, value: "分支B-1" },
        { branchIndex: 1, value: "分支B-2" },
      ]);
      return { runId: "pipe-all", deliveredPaths: ["out.md"], contentHash: "h", summary: "ok" };
    },
  };
  const result = await executePipeline(
    def,
    makeRunRecord("pipe-all", "probe", clock.iso()),
    { state: {} },
    gateway,
    clock,
    new AbortController().signal,
    { onEvent: (ev) => events.push(ev) },
  );
  assert.equal(result.state, "awaiting-author");
  assert.ok(result.delivery?.deliveredPaths);
  assert.ok(result.usage.input >= 20);
  assert.ok(events.some((e) => e.type === "stage.delta"));

  // Re-running skips already-committed steps
  await executePipeline(
    def,
    { ...result, state: "running" },
    {},
    gateway,
    clock,
    new AbortController().signal,
  );
  assert.equal(port.calls.length, 5);
});

test("builtin fanqie and toutiao stage-map.json resolve non-empty methods via methodFor", async () => {
  const fanqieProfile = await loadProfile("fanqie", "default", {
    builtinDir: path.join(ROOT, "packages/fanqie/profiles"),
  });
  const toutiaoProfile = await loadProfile("toutiao", "default", {
    builtinDir: path.join(ROOT, "packages/toutiao/profiles"),
  });
  for (const [profile, stage] of [
    [fanqieProfile, Object.keys(fanqieProfile.stageMap)[0]],
    [toutiaoProfile, Object.keys(toutiaoProfile.stageMap)[0]],
  ]) {
    assert.ok(stage);
    const res = methodFor(profile, stage);
    assert.ok(res.text.length > 0);
    assert.ok(res.hash.length > 0);
  }
});

test("assertWorkspaceWritable and assertInsideWorkspace enforce readonly and containment gates", async () => {
  assert.doesNotThrow(() => assertWorkspaceWritable(false));
  assert.throws(
    () => assertWorkspaceWritable(true),
    (err) => isAppError(err, "storage.locked"),
  );
  await withTempDir("zhizhang-gate-", async (root) => {
    assert.equal(
      assertInsideWorkspace(root, "chapters/ch01.md"),
      path.resolve(root, "chapters/ch01.md"),
    );
    for (const bad of [
      "",
      "/etc/passwd",
      "../outside.txt",
      "sub/../../escape",
      "CON.txt",
      "dir/nul",
    ]) {
      assert.throws(
        () => assertInsideWorkspace(root, bad),
        (err) => isAppError(err, "input.invalid"),
      );
    }
    await withTempDir("zhizhang-out-", async (outside) => {
      let linked = false;
      try {
        await fs.symlink(outside, path.join(root, "link"));
        linked = true;
      } catch (err) {
        if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
      }
      if (linked) {
        assert.throws(
          () => assertInsideWorkspace(root, "link/secret.txt"),
          (err) => isAppError(err, "input.invalid"),
        );
      }
    });
  });
});
