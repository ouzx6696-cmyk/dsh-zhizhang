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
const {
  createReadMethodTool,
  invalidateProfileCache,
  loadProfile,
  methodFor,
  validateStageMapJson,
} = await importTs("packages/core/src/methods/index.ts");
const { calculateCost, createModelGateway, estimateTokensRaw } = await importTs(
  "packages/core/src/model/index.ts",
);
const corePipeline = await importTs("packages/core/src/pipeline/index.ts");
const { emptyUsage, executePipeline } = corePipeline;
const {
  arr,
  bool,
  desc,
  int,
  isRecord,
  lit,
  num,
  nullable,
  obj,
  opt,
  parseModelJson,
  record,
  str,
  toJsonSchema,
} = await importTs("packages/core/src/schema/index.ts");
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
  assert.equal(commands.length, 58);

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

test("parseModelJson 剥离代码围栏、裁剪严格对象多余字段并把异常统一转为 model.output_invalid", () => {
  const Schema = obj({
    name: str({ min: 1 }),
    meta: record(str()),
    items: arr(obj({ id: int({ min: 1 }) })),
  });
  const parsed = parseModelJson(
    '分析如下：\n```json\n{"name":"青崖","extraRoot":123,"meta":{"k":"v","keepExtra":"ok"},"items":[{"id":1,"noise":true}]}\n```\n结束。',
    Schema,
    "test.stage",
  );
  assert.deepEqual(parsed, { name: "青崖", meta: { k: "v", keepExtra: "ok" }, items: [{ id: 1 }] });

  assert.throws(
    () => parseModelJson("not json at all", Schema, "test.stage"),
    (err) => isAppError(err, "model.output_invalid"),
  );
  assert.throws(
    () => parseModelJson('{"name":"","meta":{},"items":[]}', Schema, "test.stage"),
    (err) => isAppError(err, "model.output_invalid"),
  );
});

test("executePipeline 在 model.output_invalid 重试时把上次错误附带到纠错提示中", async () => {
  const clock = createFakeClock(2000);
  const prompts = [];
  let attempt = 0;
  const gw = createModelGateway(
    {
      async stream(req) {
        prompts.push(req.user);
        attempt += 1;
        return {
          text: attempt === 1 ? "bad output" : '{"ok":true}',
          usage: { input: 20, cachedInput: 0, output: 10 },
          cost: 0,
        };
      },
    },
    { globalConcurrency: 1, perRunConcurrency: 1, roles: {} },
    clock,
  );
  const Schema = obj({ ok: bool });
  const def = {
    kind: "test.retry",
    request: obj({}),
    async context(target, req) {
      return { runId: "r1", target, request: req, state: {} };
    },
    async run(runner) {
      return runner.stage(
        {
          id: "s1",
          title: "s1",
          role: "planner",
          input: () => ({ x: 1 }),
          shape: '{"ok":true}',
          format: "json",
          parse: (raw) => parseModelJson(raw, Schema, "s1"),
          retries: 1,
        },
        { prefix: [], suffix: [], omitted: [], estimate: 0 },
      );
    },
    async deliver(res) {
      return {
        runId: "r1",
        deliveredPaths: [],
        contentHash: sha256(JSON.stringify(res)),
        summary: "ok",
      };
    },
  };
  const rec = await executePipeline(
    def,
    makeRunRecord("r1", "test.retry"),
    { runId: "r1", target: { mode: "fanqie", path: "/tmp/w" }, request: {}, state: {} },
    gw,
    clock,
    new AbortController().signal,
  );
  assert.equal(rec.state, "awaiting-author");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /上一次输出校验失败/);
});

test("calculateCost 不对 uncached input 二次扣减 cachedInput，并计入 cacheWrite 成本", () => {
  const cost = calculateCost(
    { input: 500_000, cachedInput: 1_000_000, cacheWrite: 200_000, output: 100_000 },
    { inputPer1M: 3, cachedInputPer1M: 0.3, cacheWritePer1M: 3.75, outputPer1M: 15 },
  );
  assert.ok(cost !== null);
  assert.ok(Math.abs(cost - (1.5 + 0.3 + 0.75 + 1.5)) < 1e-9);
});

test("executePipeline 保持 L6 静态 system 不变、将阶段方法放入 user 并传递作品级稳定 sessionId", async () => {
  const clock = createFakeClock(3000);
  await withTempDir("zz-cache-split-", async (dir) => {
    const profileDir = path.join(dir, "profiles", "default");
    await fs.mkdir(profileDir, { recursive: true });
    await fs.writeFile(path.join(profileDir, "profile.json"), JSON.stringify({ name: "默认" }));
    await fs.writeFile(
      path.join(profileDir, "stage-map.json"),
      JSON.stringify({
        s1: { take: [{ file: "m1.md" }] },
        s2: { take: [{ file: "m2.md" }] },
      }),
    );
    await fs.writeFile(path.join(profileDir, "m1.md"), "STAGE_ONE_METHOD");
    await fs.writeFile(path.join(profileDir, "m2.md"), "STAGE_TWO_METHOD");

    const seen = [];
    const workPath = path.join(dir, "work-1");
    const gw = createModelGateway(
      {
        async stream(req) {
          seen.push(req);
          return { text: "ok", usage: { input: 10, cachedInput: 5, output: 5 }, cost: 0 };
        },
      },
      { globalConcurrency: 1, perRunConcurrency: 1, roles: {} },
      clock,
    );
    const staticPacket = {
      prefix: [
        {
          id: "l6",
          layer: 6,
          text: "STATIC_WORK_PREFIX",
          required: true,
          tokens: 10,
          reason: "foundation",
          source: { kind: "plan", ref: "foundation.json" },
        },
      ],
      suffix: [],
      omitted: [],
      estimate: 10,
    };
    const stageSpec = (id) => ({
      id,
      title: id,
      role: "writer",
      method: { stage: id },
      input: () => `INPUT_${id}`,
      shape: "",
      format: "text",
      parse: (raw) => raw,
    });
    const target = { mode: "fanqie", path: workPath };
    await executePipeline(
      {
        kind: "test.cache",
        request: obj({}),
        async context(t, r) {
          return {
            runId: "r-cache-1",
            target: t,
            request: r,
            state: {},
            profileId: "default",
            profileRoots: { builtinDir: path.join(dir, "profiles") },
          };
        },
        async run(runner) {
          await runner.stage(stageSpec("s1"), staticPacket);
          await runner.stage(stageSpec("s2"), staticPacket);
          return "done";
        },
        async deliver() {
          return { runId: "r-cache-1", deliveredPaths: [], contentHash: "h", summary: "ok" };
        },
      },
      { ...makeRunRecord("r-cache-1", "test.cache"), target },
      {
        runId: "r-cache-1",
        target,
        request: {},
        state: {},
        profileId: "default",
        profileRoots: { builtinDir: path.join(dir, "profiles") },
      },
      gw,
      clock,
      new AbortController().signal,
    );
    assert.equal(seen.length, 2);
    assert.equal(seen[0].system, "STATIC_WORK_PREFIX");
    assert.equal(seen[1].system, "STATIC_WORK_PREFIX");
    assert.ok(seen[0].user.includes("STAGE_ONE_METHOD"));
    assert.ok(seen[1].user.includes("STAGE_TWO_METHOD"));
    assert.equal(seen[0].sessionId, seen[1].sessionId);
    assert.ok(seen[0].sessionId.startsWith("work:fanqie:"));
    assert.ok(seen[0].sessionId.length <= 64);
  });
});

test("Wave 2: overlay profiles inherit parent files/stageMap, reject cycles, validate stage-map.json, and calibrate model tokens", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zz-overlay-"));
  try {
    const builtinDir = path.join(dir, "builtin");
    const userDir = path.join(dir, "user");
    await fs.mkdir(path.join(builtinDir, "default"), { recursive: true });
    await fs.mkdir(path.join(userDir, "fanqie", "custom-ov"), { recursive: true });
    await fs.mkdir(path.join(userDir, "fanqie", "cyc-a"), { recursive: true });
    await fs.mkdir(path.join(userDir, "fanqie", "cyc-b"), { recursive: true });

    await fs.writeFile(
      path.join(builtinDir, "default", "profile.json"),
      JSON.stringify({ name: "默认" }),
    );
    await fs.writeFile(
      path.join(builtinDir, "default", "base.md"),
      "# 基石\n\n## 一、基节\n原文内容\n",
    );
    await fs.writeFile(
      path.join(builtinDir, "default", "extra.md"),
      "# 扩展\n\n## 唯一\n未修改保留\n",
    );
    await fs.writeFile(
      path.join(builtinDir, "default", "stage-map.json"),
      JSON.stringify({
        s1: { take: [{ file: "base.md", sections: ["一、基节"] }, { file: "extra.md" }] },
      }),
    );
    await fs.writeFile(
      path.join(userDir, "fanqie", "custom-ov", "profile.json"),
      JSON.stringify({ name: "轻覆盖", extends: "default" }),
    );
    await fs.writeFile(
      path.join(userDir, "fanqie", "custom-ov", "base.md"),
      "# 基石\n\n## 一、基节\n覆盖内容\n",
    );

    invalidateProfileCache();
    const prof = await loadProfile("fanqie", "custom-ov", { builtinDir, userDir });
    const resolved = methodFor(prof, "s1");
    assert.ok(resolved.text.includes("覆盖内容"));
    assert.ok(resolved.text.includes("未修改保留"));

    const badMap = validateStageMapJson(
      JSON.stringify({ s1: { take: [{ file: "base.md", sections: ["不存在标题"] }] } }),
      prof.files,
    );
    assert.equal(badMap.ok, false);
    assert.equal(validateStageMapJson(JSON.stringify(prof.stageMap), prof.files).ok, true);

    // Wave 4: stage-map.json append inheritance merges onto parent take
    await fs.writeFile(
      path.join(userDir, "fanqie", "custom-ov", "addon.md"),
      "# 叠加\n\n## 一、附加细则\n风格叠加细则内容\n",
    );
    await fs.writeFile(
      path.join(userDir, "fanqie", "custom-ov", "stage-map.json"),
      JSON.stringify({
        s1: { append: [{ file: "addon.md", sections: ["一、附加细则"], maxChars: 600 }] },
      }),
    );
    invalidateProfileCache();
    const profAppend = await loadProfile("fanqie", "custom-ov", { builtinDir, userDir });
    const resolvedAppend = methodFor(profAppend, "s1");
    assert.ok(resolvedAppend.text.includes("覆盖内容"));
    assert.ok(resolvedAppend.text.includes("风格叠加细则内容"));
    assert.equal(
      validateStageMapJson(
        JSON.stringify({ s1: { append: [{ file: "addon.md", sections: ["一、附加细则"] }] } }),
        profAppend.files,
      ).ok,
      true,
    );
    assert.equal(validateStageMapJson(JSON.stringify({ s1: {} }), profAppend.files).ok, false);

    await fs.writeFile(
      path.join(userDir, "fanqie", "cyc-a", "profile.json"),
      JSON.stringify({ extends: "cyc-b" }),
    );
    await fs.writeFile(
      path.join(userDir, "fanqie", "cyc-b", "profile.json"),
      JSON.stringify({ extends: "cyc-a" }),
    );
    await assert.rejects(
      () => loadProfile("fanqie", "cyc-a", { builtinDir, userDir }),
      (e) => isAppError(e, "storage.format_unsupported"),
    );

    const sampleCjk = "沈砚推开账房铁门核对昨夜票据。".repeat(4);
    assert.ok(estimateTokensRaw(sampleCjk, "deepseek-chat") < estimateTokensRaw(sampleCjk));
    assert.ok(estimateTokensRaw(sampleCjk, "claude-3-7-sonnet") > estimateTokensRaw(sampleCjk));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("createWatchdog, withRetry, and clearStaleLock(samePidLeaked) enforce timeout, retry, and orphan recovery", async () => {
  const { createWatchdog } = await importTs("packages/core/src/model/watchdog.ts");
  const { withRetry } = await importTs("packages/core/src/model/retry.ts");
  const { inspectStaleLocks, clearStaleLock } = await importTs(
    "packages/core/src/lock/write-lock.ts",
  );
  const os = await import("node:os");

  // 1. Watchdog: poke extends deadline; stall aborts with model.stalled; parent abort propagates
  const p1 = new AbortController();
  const wd1 = createWatchdog(p1.signal, 30, 30);
  assert.equal(wd1.hasSeenFirst(), false);
  wd1.poke();
  assert.equal(wd1.hasSeenFirst(), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(wd1.signal.aborted, true);
  assert.equal(wd1.signal.reason?.code, "model.stalled");
  wd1.dispose();

  const p2 = new AbortController();
  const wd2 = createWatchdog(p2.signal, 5000, 5000);
  p2.abort();
  assert.equal(wd2.signal.aborted, true);
  assert.equal(classify(wd2.signal.reason).code, "run.stopped");
  wd2.dispose();

  // 2. withRetry: retries retryable errors, calls onReset, stops on non-retryable
  const clock = createFakeClock(1000);
  let attempts = 0;
  let resets = 0;
  const val = await withRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new AppError("model.rate_limited", "限流");
      return "ok";
    },
    clock,
    new AbortController().signal,
    0,
    () => {
      resets += 1;
    },
  );
  assert.equal(val, "ok");
  assert.equal(attempts, 3);
  assert.equal(resets, 2);

  await assert.rejects(
    () =>
      withRetry(
        async () => {
          throw new AppError("input.invalid", "不重试");
        },
        clock,
        new AbortController().signal,
        0,
      ),
    (e) => isAppError(e, "input.invalid"),
  );

  // 3. clearStaleLock clears same-PID leaked lock dirs (orphan: true, pid === process.pid)
  await withTempDir("zz-samepid-lock-", async (dir) => {
    const lockDir = path.join(dir, ".zhizhang-lock-leaked");
    await fs.mkdir(lockDir, { recursive: true });
    await fs.writeFile(
      path.join(lockDir, "owner.json"),
      JSON.stringify({
        pid: process.pid,
        host: os.hostname(),
        owner: `${os.hostname()}:${process.pid}`,
        acquiredAt: new Date(Date.now() - 120_000).toISOString(),
      }),
    );
    const oldTime = new Date(Date.now() - 120_000);
    await fs.utimes(lockDir, oldTime, oldTime);
    const stale = await inspectStaleLocks(dir);
    assert.equal(stale.length, 1);
    assert.equal(stale[0].orphan, true);
    assert.equal(stale[0].pid, process.pid);
    await clearStaleLock(stale[0], { confirmedByAuthor: true }, [dir]);
    const after = await inspectStaleLocks(dir);
    assert.equal(after.length, 0);
  });
});
