import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addAgentUsage,
  buildSharedPrefixSystem,
  computeCacheTelemetry,
  emptyAgentUsage,
} from "@zhizhang/core/agent";
import { AppError, CODES, classify, isAppError, serializeError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  contentRevision,
  isEnoent,
  isPathInside,
  sha256,
} from "@zhizhang/core/fs";
import { makeIntentWrite } from "@zhizhang/core/journal";
import { clearStaleLock, inspectStaleLocks, withWriteLock } from "@zhizhang/core/lock";
import {
  calculateCost,
  createConcurrencyLimiter,
  createWatchdog,
  estimateTokensRaw,
  withRetry,
} from "@zhizhang/core/model";
import {
  arr,
  bool,
  desc,
  int,
  isRecord,
  lit,
  nullable,
  num,
  obj,
  opt,
  record,
  str,
  toJsonSchema,
} from "@zhizhang/core/schema";
import {
  cleanInvisibleChars,
  clipText,
  decodeTextBytes,
  extractCjkCore,
  hasNormalizedQuote,
  isValidResourceSegment,
  locateQuote,
  normalizeFullwidthDigits,
  normalizeQuoteWhitespace,
} from "@zhizhang/core/text";
import { assertInsideWorkspace, assertWorkspaceWritable, defineTool } from "@zhizhang/core/tool";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";

test("agent 模块提供缓存遥测与共享前缀组装", () => {
  const u1 = addAgentUsage(emptyAgentUsage(), {
    input: 200,
    cachedInput: 800,
    output: 100,
    cacheWrite: 50,
    cost: 0.1,
  });
  const tel = computeCacheTelemetry(u1);
  assert.equal(tel.inputTokens, 1050);
  assert.equal(tel.cachedTokens, 800);
  assert.equal(tel.cacheWriteTokens, 50);
  assert.equal(tel.hitRate, 76.2);
  assert.equal(buildSharedPrefixSystem(["A", "", undefined, "B"]), "A\n\nB");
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

test("core/text locateQuote, normalizeQuoteWhitespace, clipText, decoding & resource segments", () => {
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

  assert.equal(locateQuote(source, "天外飞仙御剑而来斩断千丈瀑布").status, "unverified");
  assert.equal(locateQuote(source, "短句").status, "unverified");
  assert.equal(extractCjkCore("A1，青铜铃！"), "青铜铃");

  const norm = normalizeQuoteWhitespace("  第一句\n\t  第二句   第三句  ");
  assert.equal(norm, "第一句 第二句 第三句");
  assert.equal(hasNormalizedQuote(norm, "第一句   第二句"), true);
  assert.equal(hasNormalizedQuote(norm, "不存在的片段"), false);
  assert.equal(hasNormalizedQuote(norm, "   "), false);

  assert.deepEqual(clipText("abcdef", 4), { text: "abcd", truncated: true });
  assert.deepEqual(clipText("abcd", 4), { text: "abcd", truncated: false });

  assert.equal(isValidResourceSegment("ch-001"), true);
  assert.equal(isValidResourceSegment("CON.txt"), false);
  assert.equal(isValidResourceSegment("bad."), false);

  const utf8 = decodeTextBytes(Buffer.from("织章正文", "utf8"));
  assert.equal(utf8.encoding, "utf-8");
  assert.equal(utf8.text, "织章正文");
  const gbk = decodeTextBytes(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]));
  assert.equal(gbk.encoding, "gb18030");
  assert.equal(gbk.text, "你好");

  // 清理中段 BOM 与零宽字符 + 全角数字归一化
  assert.equal(cleanInvisibleChars("甲\ufeff乙\u200b丙\u200c丁\u200d戊\u2060"), "甲乙丙丁戊");
  assert.equal(normalizeFullwidthDigits("第１２３章 x²"), "第123章 x²");

  // maxBytes 保护
  assert.throws(
    () => decodeTextBytes(Buffer.from("0123456789", "utf8"), { maxBytes: 4 }),
    (err) => isAppError(err, "input.invalid"),
  );

  // 稀疏坏字节 UTF-8 恢复（单坏字节混在纯 UTF-8 简体中文中，应走 utf-8-recovered）
  const sparseUtf8 = Buffer.concat([
    Buffer.from("林川推开铁门听见檐下雨声不断落下来，青砖台阶湿滑难行。".repeat(3), "utf8"),
    Buffer.from([0xff]),
    Buffer.from("他把油灯举高了一寸，照亮走廊尽头的旧木牌。", "utf8"),
  ]);
  const recovered = decodeTextBytes(sparseUtf8);
  assert.equal(recovered.encoding, "utf-8-recovered");
  assert.ok(recovered.text.includes("林川推开铁门"));
  assert.ok(recovered.text.includes("旧木牌"));

  // Big5 误按 GB18030 解码保护：构造真实 Big5 繁体长句（常用简体字占比 < 25%）
  // Big5 "繁體中文測試內文" 重复拼接：A6 72(繁=A7 c1? 用常见 Big5 高频码位构造合法 Big5 且 GB18030 罕见字)
  const big5Chunk = Buffer.from([
    0xa4, 0xa4, 0xa4, 0xe5, 0xc1, 0x63, 0xc5, 0xe9, 0xb4, 0xfa, 0xb8, 0xd5, 0xa4, 0xba, 0xae, 0x65,
    0xb0, 0xca, 0xbe, 0xf7, 0xb7, 0x7c, 0xc4, 0xb3, 0xc5, 0xaa, 0xa8, 0xec, 0xbb, 0xa1, 0xa4, 0x46,
  ]);
  const big5Buf = Buffer.concat(Array.from({ length: 6 }, () => big5Chunk));
  assert.throws(
    () => decodeTextBytes(big5Buf),
    (err) => isAppError(err, "storage.format_unsupported"),
  );
  const big5Decoded = decodeTextBytes(big5Buf, { big5Mode: "decode" });
  assert.equal(big5Decoded.encoding, "big5");
  assert.ok(big5Decoded.text.includes("中文"));
  const big5Ignored = decodeTextBytes(big5Buf, { big5Mode: "ignore" });
  assert.equal(big5Ignored.encoding, "gb18030");
});

test("core/fs isPathInside, contentRevision, assertRevisionMatch & intent helpers", async () => {
  const root = path.resolve("zhizhang-sandbox-root");
  assert.equal(isPathInside(root, root), true);
  assert.equal(isPathInside(root, root, { strict: true }), false);
  assert.equal(isPathInside(root, path.join(root, "sub", "a.md"), { strict: true }), true);
  assert.equal(isPathInside(root, path.resolve(root, "..", "escape.md")), false);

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
    assert.equal(created.beforeHash, null);
    await fs.writeFile(file, '{"v":1}', "utf8");
    const updated = await makeIntentWrite(file, '{"v":2}');
    assert.equal(updated.beforeHash, sha256('{"v":1}'));
    assert.equal(updated.after, '{"v":2}');
  });
});

test("toJsonSchema exports full JSON Schema and defineTool attaches jsonSchema", () => {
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

  const parsedObj = ParamsSchema(
    {
      chapterId: "ch-001",
      limit: 10,
      mode: "fast",
      score: null,
      tags: ["a"],
      flags: { ok: true },
    },
    "params",
  );
  assert.deepEqual(parsedObj, {
    chapterId: "ch-001",
    limit: 10,
    mode: "fast",
    score: null,
    tags: ["a"],
    flags: { ok: true },
  });
  assert.throws(
    () =>
      ParamsSchema(
        {
          chapterId: "ch-001",
          mode: "fast",
          score: null,
          tags: ["a"],
          flags: { ok: true },
          extraUnexpected: 1,
        },
        "params",
      ),
    (err) => isAppError(err, "input.invalid"),
  );

  const tool = defineTool({
    name: "sample_tool",
    description: "示例工具",
    roles: ["lead"],
    params: ParamsSchema,
    run: async () => ({ ok: true }),
  });
  assert.deepEqual(tool.jsonSchema, schema);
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

test("model concurrency, cost, token estimation, watchdog, retry & orphan lock recovery", async () => {
  const limiter = createConcurrencyLimiter({ globalConcurrency: 2, perRunConcurrency: 1 });
  let active = 0;
  let peak = 0;
  const runTask = (scope, ms) =>
    limiter.run(scope, async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, ms));
      active -= 1;
      return scope;
    });
  const res = await Promise.all([runTask("s1", 20), runTask("s1", 20), runTask("s2", 20)]);
  assert.deepEqual(res, ["s1", "s1", "s2"]);
  assert.equal(peak, 2);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => limiter.run("s1", async () => "never", ac.signal),
    (err) => isAppError(err, "run.stopped"),
  );

  const cost = calculateCost(
    { input: 500_000, cachedInput: 1_000_000, cacheWrite: 200_000, output: 100_000 },
    { inputPer1M: 3, cachedInputPer1M: 0.3, cacheWritePer1M: 3.75, outputPer1M: 15 },
  );
  assert.ok(cost !== null && Math.abs(cost - (1.5 + 0.3 + 0.75 + 1.5)) < 1e-9);

  const sampleCjk = "沈砚推开账房铁门核对昨夜票据。".repeat(4);
  assert.ok(estimateTokensRaw(sampleCjk, "deepseek-chat") < estimateTokensRaw(sampleCjk));
  assert.ok(estimateTokensRaw(sampleCjk, "claude-3-7-sonnet") > estimateTokensRaw(sampleCjk));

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

  await withTempDir("zhizhang-orphan-lock-", async (dir) => {
    const lockDir = path.join(dir, ".zhizhang-lock-work-book1");
    await fs.mkdir(lockDir);
    assert.equal((await inspectStaleLocks(dir)).length, 0);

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

    // 同 PID 遗留锁 & 损坏 owner.json 锁均可识别并清理；活跃进程非超龄锁不可清理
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

    const oldTime = new Date(Date.now() - 120_000);
    await fs.utimes(lockDir, oldTime, oldTime);
    const samePid = await inspectStaleLocks(dir);
    assert.equal(samePid.length, 1);
    assert.equal(samePid[0].orphan, true);
    await clearStaleLock(samePid[0], { confirmedByAuthor: true }, [dir]);
    assert.equal((await inspectStaleLocks(dir)).length, 0);

    const corruptDir = path.join(dir, ".zhizhang-lock-corrupt");
    await fs.mkdir(corruptDir);
    await fs.writeFile(path.join(corruptDir, "owner.json"), "{ invalid json", "utf8");
    await fs.utimes(corruptDir, oldTime, oldTime);
    const corrupt = await inspectStaleLocks(dir);
    assert.equal(corrupt.length, 1);
    await clearStaleLock(corrupt[0], { confirmedByAuthor: true }, [dir]);
    assert.equal((await inspectStaleLocks(dir)).length, 0);

    // 通用 ResourceKind 命名空间：支持任意合法小写标识，拒绝非法命名
    const customTarget = path.join(dir, "custom-item");
    const customRes = await withWriteLock(
      { kind: "custom-ns", path: customTarget },
      clock,
      async () => "locked-ok",
    );
    assert.equal(customRes, "locked-ok");
    for (const badKind of ["../bad", "UPPER", "1digit", ""]) {
      await assert.rejects(
        () => withWriteLock({ kind: badKind, path: customTarget }, clock, async () => "no"),
        (err) => isAppError(err, "input.invalid"),
      );
    }
  });
});
