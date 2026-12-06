import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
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
  deleteUserSkill,
  forkBuiltinSkill,
  listSkills,
  listStylePacks,
  loadSkill,
  readSkillRaw,
  readSkillReference,
  renderSkillIndex,
  resolveSkillSlot,
  saveUserSkill,
} = await importTs("packages/core/src/skills/index.ts");
const { calculateCost, estimateTokensRaw } = await importTs("packages/core/src/model/index.ts");
const coreAgent = await importTs("packages/core/src/agent/index.ts");
const { addAgentUsage, buildSharedPrefixSystem, computeCacheTelemetry, emptyAgentUsage } =
  coreAgent;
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

test("core/skills 支持 Level-1 索引、Level-2 正文加载、Level-3 参考文档与风格包叠加", async () => {
  const roots = { builtinDir: path.join(ROOT, "packages/fanqie/skills") };
  const skills = await listSkills("fanqie", roots);
  assert.ok(skills.length >= 8);
  const idxText = renderSkillIndex(skills);
  assert.ok(idxText.includes("(write-chapter)"));

  const doc = await loadSkill("fanqie", "write-chapter", roots, { stylePack: "urban-fast" });
  assert.equal(doc.id, "write-chapter");
  assert.equal(doc.appliedStyle, "urban-fast");
  assert.ok(doc.body.length > 100);
  assert.ok(doc.body.includes("当前生效垂直风格包"));
  assert.ok(doc.references.length > 0);

  const refOut = await readSkillReference("fanqie", "write-chapter", doc.references[0], roots);
  assert.ok(refOut.text.length > 20);

  await assert.rejects(
    () => readSkillReference("fanqie", "write-chapter", "../outside.md", roots),
    (err) => isAppError(err, "input.invalid"),
  );
  await assert.rejects(
    () => loadSkill("fanqie", "non-existent-skill", roots),
    (err) => isAppError(err, "input.not_found"),
  );
});

test("core/skills 通用兼容层支持块标量/嵌套字段/无头推断、任意相对参考、多根启停与诊断", async () => {
  const { listSkillsWithDiagnostics, parseSkillDocument, renderCompatBridge, saveUserSkill } =
    await importTs("packages/core/src/skills/index.ts");

  // 1. YAML 多行块标量 + 嵌套 metadata + allowed-tools 别名
  const parsedYaml = parseSkillDocument(
    [
      "---",
      "name: 社区古言润色",
      "description: |",
      "  第一行描述",
      "  第二行描述",
      "allowed-tools: Read, Write",
      "metadata:",
      "  author: community",
      "  version: 1.0.0",
      "---",
      "",
      "先检查节奏与细节，再出稿。",
    ].join("\n"),
    "community-polish",
    "fanqie",
    "community-polish/SKILL.md",
  );
  assert.equal(parsedYaml.meta.name, "社区古言润色");
  assert.equal(parsedYaml.meta.description, "第一行描述\n第二行描述");
  assert.deepEqual(parsedYaml.meta.allowedTools, ["Read", "Write"]);

  // 2. 缺 frontmatter 宽容推断
  const inferred = parseSkillDocument(
    "# 对话节奏诊断\n\n分析对白推拉感并给出修改意见。\n",
    "dialogue-check",
    "fanqie",
    "dialogue-check/SKILL.md",
    { tolerateMissingFrontmatter: true },
  );
  assert.equal(inferred.meta.name, "对话节奏诊断");
  assert.equal(inferred.meta.compatMode, "inferred");
  assert.match(inferred.meta.description, /分析对白推拉感/);

  // 3. 多根扫描、任意相对路径参考、启停屏蔽与损坏诊断
  await withTempDir("zz-skill-compat-", async (dir) => {
    const builtinDir = path.join(dir, "builtin");
    const extraDir = path.join(dir, "external");
    const wsDir = path.join(dir, "ws-skills");
    const userDir = path.join(dir, "user-skills");
    await fs.mkdir(builtinDir, { recursive: true });
    await fs.mkdir(path.join(extraDir, "ext-skill", "docs"), { recursive: true });
    await fs.mkdir(path.join(extraDir, "broken-skill"), { recursive: true });
    await fs.mkdir(wsDir, { recursive: true });

    await fs.writeFile(
      path.join(extraDir, "ext-skill", "SKILL.md"),
      "# 外部节奏技法\n\n参考 [节奏表](docs/rhythm.md)。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(extraDir, "ext-skill", "docs", "rhythm.md"),
      "## 短切\n快切收尾。",
      "utf8",
    );
    await fs.writeFile(
      path.join(extraDir, "broken-skill", "SKILL.md"),
      "---\nbad line\n---\nbody",
      "utf8",
    );

    await saveUserSkill(
      userDir,
      "fanqie",
      "imported-pack",
      "---\nname: 导入包\ndescription: 描述\n---\n请阅读 docs/guide.md",
      [{ path: "docs/guide.md", content: "# 指南\n保持自然。" }],
    );

    const roots = {
      builtinDir,
      extraDirs: [extraDir],
      workspaceDir: wsDir,
      userDir,
      disabledIds: new Set(["ext-skill"]),
    };
    const listed = await listSkillsWithDiagnostics("fanqie", roots, { includeDisabled: true });
    assert.equal(listed.diagnostics.length, 1);
    assert.ok(listed.diagnostics[0].dir.endsWith("broken-skill"));

    const ext = listed.skills.find((s) => s.id === "ext-skill");
    assert.equal(ext?.source, "external");
    assert.equal(ext?.enabled, false);
    assert.equal(ext?.compat, "adapted");
    assert.ok(ext?.references.includes("docs/rhythm.md"));

    // 默认 listSkills 屏蔽已停用技能
    const activeOnly = await listSkills("fanqie", roots);
    assert.equal(
      activeOnly.some((s) => s.id === "ext-skill"),
      false,
    );

    // 任意相对路径参考读取与越界拦截
    const enabledRoots = { ...roots, disabledIds: new Set() };
    const refRead = await readSkillReference("fanqie", "ext-skill", "docs/rhythm.md", enabledRoots);
    assert.match(refRead.text, /快切收尾/);
    await assert.rejects(
      () => readSkillReference("fanqie", "imported-pack", "../outside.md", enabledRoots),
      (err) => isAppError(err, "input.invalid"),
    );

    const bridge = renderCompatBridge("外部节奏技法", undefined, ["Read", "Write"]);
    assert.match(bridge, /skill_load/);
    assert.match(bridge, /Read, Write/);

    // 非 references/ 子目录新增参考文档也能自动触发列表缓存失效（即使 SKILL.md 未改动）
    const docsDir = path.join(extraDir, "ext-skill", "docs");
    await fs.writeFile(path.join(docsDir, "extra.md"), "# 额外技巧\n快节奏转折。", "utf8");
    const nextStamp = new Date(Date.now() + 2000);
    await fs.utimes(docsDir, nextStamp, nextStamp);
    const reloaded = await listSkillsWithDiagnostics("fanqie", enabledRoots);
    const reloadedExt = reloaded.skills.find((s) => s.id === "ext-skill");
    assert.ok(reloadedExt?.references.includes("docs/extra.md"));

    // _shared/ 单源共享参考支持：readSkillReference / readSkillRaw / forkBuiltinSkill 自动继承并自包含复制
    const sharedBuiltinDir = path.join(dir, "shared-builtin");
    const sharedUserDir = path.join(dir, "shared-user");
    await fs.mkdir(path.join(sharedBuiltinDir, "_shared"), { recursive: true });
    await fs.mkdir(path.join(sharedBuiltinDir, "demo-skill"), { recursive: true });
    await fs.writeFile(
      path.join(sharedBuiltinDir, "_shared", "common.md"),
      "# 共享规范\n只保留单源。",
      "utf8",
    );
    await fs.writeFile(
      path.join(sharedBuiltinDir, "demo-skill", "SKILL.md"),
      "---\nid: demo-skill\nname: 演示技能\ncommand: demo\ndescription: 验证 _shared 共享参考。\nmode: fanqie\nreferences:\n  - common.md\n---\n\n正文指令。",
      "utf8",
    );
    const sharedRoots = { builtinDir: sharedBuiltinDir, userDir: sharedUserDir };
    const sharedRef = await readSkillReference("fanqie", "demo-skill", "common.md", sharedRoots);
    assert.match(sharedRef.text, /只保留单源/);
    const forked = await forkBuiltinSkill(sharedRoots, "fanqie", "demo-skill", "demo-fork");
    assert.deepEqual(forked.references, ["common.md"]);
    const rawFork = await readSkillRaw("fanqie", "demo-fork", sharedRoots);
    assert.match(rawFork.references["common.md"], /只保留单源/);
  });
});

test("workbench/contract single-source COMMAND_POLICY and parseCommandInput stay synchronized", () => {
  const commands = Object.keys(COMMAND_POLICY);
  assert.equal(commands.length, 51);
  assert.equal("skills.list" in COMMAND_POLICY, true);
  assert.equal("fanqie.chapter.history" in COMMAND_POLICY, true);
  assert.equal("fanqie.plan.promote" in COMMAND_POLICY, true);
  assert.equal("fanqie.chapter.review" in COMMAND_POLICY, true);
  assert.equal("profiles.list" in COMMAND_POLICY, false);
  assert.equal("library.dissect" in COMMAND_POLICY, false);
  assert.equal("fanqie.book.export" in COMMAND_POLICY, false);
  assert.equal("toutiao.article.export" in COMMAND_POLICY, false);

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
      clock,
      workspace: () => ({
        root: wsRoot,
        configured: true,
        readonly: false,
        roots: { fanqie: fanqieRoot, toutiao: toutiaoRoot, library: libraryRoot },
      }),
    });

    const canonicalStaleLock = await fs.realpath(staleLeaseLock);
    const before = await health.inspect();
    assert.ok(before.staleLocks.some((l) => l.lockDir === canonicalStaleLock));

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
    roles: ["lead"],
    params: ParamsSchema,
    run: async () => ({ ok: true }),
  });
  assert.deepEqual(tool.jsonSchema, schema);
});

test("core/skills 支持用户自定义技能创建、派生、覆写、校验与删除，以及模型 token 估算校准", async () => {
  await withTempDir("zz-skills-crud-", async (dir) => {
    const builtinDir = path.join(ROOT, "packages/fanqie/skills");
    const userDir = path.join(dir, "user-skills");
    const roots = { builtinDir, userDir };

    // 1. 派生内置技能保留原 command 能力槽位（write-chapter 的 command 为 write），通过 /write 自动优先解析到用户派生版
    const forked = await forkBuiltinSkill(roots, "fanqie", "write-chapter", "my-chapter");
    assert.equal(forked.source, "user");
    assert.equal(forked.id, "my-chapter");
    assert.equal(forked.command, "write");
    const overridden = await loadSkill("fanqie", "/write", roots);
    assert.equal(overridden.id, "my-chapter");
    assert.equal(overridden.source, "user");
    await deleteUserSkill(userDir, "fanqie", "my-chapter");

    // 1b. 验证 4 层来源优先级：user > workspace > external > builtin（不受 id 字典序干扰）
    const extDir = path.join(dir, "ext-skills");
    const wsDir = path.join(dir, "ws-skills");
    await saveUserSkill(
      extDir,
      "fanqie",
      "aa-ext",
      "---\nid: aa-ext\nname: 外部写作\ncommand: /write\nmode: fanqie\n---\n\n外部覆盖",
    );
    await saveUserSkill(
      wsDir,
      "fanqie",
      "mm-ws",
      "---\nid: mm-ws\nname: 随书写作\ncommand: /write\nmode: fanqie\n---\n\n随书覆盖",
    );
    await saveUserSkill(
      userDir,
      "fanqie",
      "zz-user",
      "---\nid: zz-user\nname: 用户写作\ncommand: /write\nmode: fanqie\n---\n\n用户覆盖",
    );
    const fullRoots = {
      builtinDir,
      extraDirs: [path.join(extDir, "fanqie")],
      workspaceDir: path.join(wsDir, "fanqie"),
      userDir,
    };
    assert.equal((await resolveSkillSlot("fanqie", "write", fullRoots))?.id, "zz-user");
    await deleteUserSkill(userDir, "fanqie", "zz-user");
    assert.equal((await resolveSkillSlot("fanqie", "write", fullRoots))?.id, "mm-ws");
    assert.equal(
      (
        await resolveSkillSlot("fanqie", "write", {
          builtinDir,
          extraDirs: [path.join(extDir, "fanqie")],
        })
      )?.id,
      "aa-ext",
    );
    assert.equal((await resolveSkillSlot("fanqie", "write", { builtinDir }))?.id, "write-chapter");

    // 1c. 验证 id === command 的内置技能（如头条 tt-write）被用户派生后，不会被 builtin 精确 id 截胡
    const ttRoots = { builtinDir: path.join(ROOT, "packages/toutiao/skills"), userDir };
    const ttForked = await forkBuiltinSkill(ttRoots, "toutiao", "tt-write", "my-tt-write");
    assert.equal(ttForked.command, "tt-write");
    assert.equal((await loadSkill("toutiao", "tt-write", ttRoots)).id, "my-tt-write");
    await deleteUserSkill(userDir, "toutiao", "my-tt-write");

    // 2. 用户自定义新技能 + 校验
    const customMd = [
      "---",
      "id: custom-hook",
      "name: 钩子特训",
      "command: /custom-hook",
      "mode: fanqie",
      "description: 专门打磨章末强钩子的自定义技能",
      "---",
      "",
      "# 钩子特训流程",
      "每次检查章末最后三句的悬念张力。",
    ].join("\n");
    await saveUserSkill(userDir, "fanqie", "custom-hook", customMd);

    const listed = await listSkills("fanqie", roots);
    assert.ok(listed.some((s) => s.id === "custom-hook" && s.source === "user"));
    const loaded = await loadSkill("fanqie", "/custom-hook", roots);
    assert.ok(loaded.body.includes("钩子特训流程"));

    // 3. 删除用户技能（不允许删除内置技能）
    await deleteUserSkill(userDir, "fanqie", "custom-hook");
    const listedAfter = await listSkills("fanqie", roots);
    assert.equal(
      listedAfter.some((s) => s.id === "custom-hook"),
      false,
    );

    // 4. 风格包列表与 token 估算校准
    const packs = await listStylePacks("fanqie", roots);
    assert.ok(packs.length >= 3);
    const sampleCjk = "沈砚推开账房铁门核对昨夜票据。".repeat(4);
    assert.ok(estimateTokensRaw(sampleCjk, "deepseek-chat") < estimateTokensRaw(sampleCjk));
    assert.ok(estimateTokensRaw(sampleCjk, "claude-3-7-sonnet") > estimateTokensRaw(sampleCjk));
  });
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

test("createConcurrencyLimiter enforces global and per-scope concurrency caps with abort support", async () => {
  const { createConcurrencyLimiter } = await importTs("packages/core/src/model/concurrency.ts");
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
});

test("calculateCost 不对 uncached input 二次扣减 cachedInput，并计入 cacheWrite 成本", () => {
  const cost = calculateCost(
    { input: 500_000, cachedInput: 1_000_000, cacheWrite: 200_000, output: 100_000 },
    { inputPer1M: 3, cachedInputPer1M: 0.3, cacheWritePer1M: 3.75, outputPer1M: 15 },
  );
  assert.ok(cost !== null);
  assert.ok(Math.abs(cost - (1.5 + 0.3 + 0.75 + 1.5)) < 1e-9);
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

  // 4. clearStaleLock cleans up orphan lock dirs with corrupt owner.json
  await withTempDir("zz-corrupt-owner-lock-", async (dir) => {
    const lockDir = path.join(dir, ".zhizhang-lock-corrupt");
    await fs.mkdir(lockDir, { recursive: true });
    await fs.writeFile(path.join(lockDir, "owner.json"), "{ invalid json", "utf8");
    const oldTime = new Date(Date.now() - 120_000);
    await fs.utimes(lockDir, oldTime, oldTime);
    const stale = await inspectStaleLocks(dir);
    assert.equal(stale.length, 1);
    assert.equal(stale[0].orphan, true);
    await clearStaleLock(stale[0], { confirmedByAuthor: true }, [dir]);
    assert.equal((await inspectStaleLocks(dir)).length, 0);
  });
});
