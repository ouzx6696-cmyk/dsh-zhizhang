import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { isAppError } = await importTs("packages/core/src/errors/index.ts");
const { assertRevisionMatch, contentRevision } = await importTs("packages/core/src/fs/index.ts");
const { createReadMethodTool } = await importTs("packages/core/src/methods/index.ts");
const { clipText, extractCjkCore, hasNormalizedQuote, locateQuote, normalizeQuoteWhitespace } =
  await importTs("packages/core/src/text/index.ts");
const { COMMAND_POLICY, parseCommandInput } = await importTs(
  "packages/workbench/src/contract/index.ts",
);

const ROOT = process.cwd();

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
  assert.equal(commands.length, 56);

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
