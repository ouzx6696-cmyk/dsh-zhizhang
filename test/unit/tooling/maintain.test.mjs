import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { finalizeStage } from "../../../scripts/maintain/runner.mjs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkBuildWarnings, runInvariants } from "../../../scripts/maintain/invariants.mjs";
import {
  dedupeFindings,
  parseEslintOutput,
  parseGuardOutput,
  parseNodeTestOutput,
  parsePrettierOutput,
  parseTscOutput,
} from "../../../scripts/maintain/parsers.mjs";
import {
  listAllTestFiles,
  PACKAGE_RULES,
  planScope,
  readChangedFiles,
} from "../../../scripts/maintain/scope.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import { REPO_ROOT } from "../../support/harness.mjs";

test("maintain parsers 正确解析并去重 tsc / eslint / prettier / guard / node:test 报错", () => {
  const tsc = parseTscOutput(
    `apps/desktop/src/main/index.ts(12,5): error TS2345: Argument of type 'string' is not assignable.`,
    "/repo",
  );
  assert.equal(tsc.length, 1);
  assert.equal(tsc[0].code, "TS2345");
  assert.equal(tsc[0].file, "apps/desktop/src/main/index.ts");

  const eslint = parseEslintOutput(
    `/repo/packages/core/src/a.ts\n  3:7  warning  Unused var  @typescript-eslint/no-unused-vars\n  8:1  error    Unexpected  no-empty`,
    "/repo",
  );
  assert.equal(eslint.length, 2);
  assert.equal(eslint[0].severity, "warning");
  assert.equal(eslint[1].code, "no-empty");

  const prettier = parsePrettierOutput("[warn] scripts/run-tests.mjs", "/repo");
  assert.equal(prettier.length, 1);
  assert.equal(prettier[0].file, "scripts/run-tests.mjs");

  const guard = parseGuardOutput("[G-core] forbidden import in packages/agent/src/x.ts -> node:fs");
  assert.equal(guard.length, 1);
  assert.equal(guard[0].code, "G-core");

  const nodeTest = parseNodeTestOutput(
    [
      "✖ broken case (12ms)",
      "✖ second case (3ms)",
      "test at test\\unit\\core\\primitives.test.mjs:10:1",
    ].join("\n"),
  );
  assert.equal(nodeTest.length, 2);

  const deduped = dedupeFindings([tsc[0], { ...tsc[0] }]);
  assert.equal(deduped.length, 1);
});

test("maintain scope 规则映射新 3 层测试目录，且所有 PACKAGE_RULES 目标均可命中真实测试文件", () => {
  const allTests = listAllTestFiles(REPO_ROOT);
  assert.ok(allTests.length > 0);
  assert.equal(
    allTests.some((t) => t.startsWith("test/engine/")),
    false,
    "旧平铺 test/engine 目录应已清理",
  );

  for (const rule of PACKAGE_RULES) {
    for (const target of rule.tests) {
      if (target === "all") continue;
      const matches = allTests.filter((t) => t === target || t.startsWith(target));
      assert.ok(
        matches.length >= 1,
        `PACKAGE_RULES[${rule.name}] 目标 "${target}" 未匹配到任何真实测试文件`,
      );
    }
  }

  const fanqiePlan = planScope(["packages/fanqie/src/bible/store.ts"], allTests);
  assert.ok(fanqiePlan.tests.includes("test/integration/fanqie/bible-and-chapters.test.mjs"));
  assert.ok(fanqiePlan.tests.includes("test/contract/workbench-commands.test.mjs"));
  assert.equal(fanqiePlan.needInvariants, false);

  const skillsPlan = planScope(["packages/fanqie/skills/write/SKILL.md"], allTests);
  assert.ok(skillsPlan.tests.includes("test/contract/skills-and-tools.test.mjs"));
  assert.ok(skillsPlan.tests.includes("test/unit/core/skills.test.mjs"));
  assert.equal(skillsPlan.needAssets, true);

  const uiPlan = planScope(["packages/ui/src/tokens/tokens.css"], allTests);
  assert.ok(uiPlan.tests.includes("test/unit/ui/tokens-and-contrast.test.mjs"));
  assert.equal(uiPlan.needInvariants, true);
  assert.equal(uiPlan.needAssets, true);

  const rendererCssPlan = planScope(["apps/desktop/src/renderer/styles/index.css"], allTests);
  assert.ok(rendererCssPlan.tests.includes("test/unit/renderer/helpers.test.mjs"));
  assert.equal(rendererCssPlan.needInvariants, true);

  const supportPlan = planScope(["test/support/harness.mjs"], allTests);
  assert.equal(supportPlan.fullTest, true);
  assert.equal(supportPlan.tests.length, allTests.length);

  const directPlan = planScope(["test/unit/tooling/maintain.test.mjs"], allTests);
  assert.deepEqual(directPlan.tests, ["test/unit/tooling/maintain.test.mjs"]);
});

test("maintain invariants 检测 CSS @layer 源声明、编译层序倒置与构建外置告警", async () => {
  await withTempDir("zz-inv-", async (dir) => {
    const srcCss = path.join(dir, "apps/desktop/src/renderer/styles");
    const outCss = path.join(dir, "apps/desktop/out/renderer/assets");
    fs.mkdirSync(srcCss, { recursive: true });
    fs.mkdirSync(outCss, { recursive: true });
    fs.writeFileSync(path.join(srcCss, "index.css"), "body { color: red; }\n");
    fs.writeFileSync(
      path.join(outCss, "index-abc.css"),
      "@layer primitives, layout, features; @layer features{} @layer primitives{} @layer layout{}",
    );

    const findings = runInvariants(dir);
    assert.ok(findings.some((f) => f.code === "CSS_LAYER_ORDER"));
    assert.ok(findings.some((f) => f.code === "CSS_UI_UNLAYERED"));
    assert.ok(findings.some((f) => f.code === "CSS_BUNDLE_ORDER_INVERSION"));
  });

  const buildWarns = checkBuildWarnings(
    '▲ [WARNING] "fs" has been externalized for browser compatibility',
    "build-web",
  );
  assert.equal(buildWarns.length, 1);
  assert.equal(buildWarns[0].code, "BUILD_NODE_EXTERNALIZED");
});

test("变更范围：缺 Git、坏基线及未命中测试不能当作零改动，保留含空格中文文件名", async () => {
  await withTempDir("zz-scope-", async (dir) => {
    assert.throws(() => readChangedFiles(dir), /npm run verify/);
    const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    try {
      git("init", "-q");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      // 源码包只需 Node；没有 Git 时前一个断言已验证明确报错。
      return;
    }
    assert.throws(() => readChangedFiles(dir, "no-such-commit"), /Git rev-parse/);
    assert.throws(() => readChangedFiles(dir, ""), /--base/);
    fs.writeFileSync(path.join(dir, "未提交 文件.ts"), "");
    assert.deepEqual(readChangedFiles(dir), ["未提交 文件.ts"]);
  });
  const all = listAllTestFiles(REPO_ROOT);
  for (const file of [
    "package-lock.json",
    "apps/desktop/electron-builder.yml",
    "scripts/verify-release.mjs",
    "test/desktop/web.spec.mjs",
  ]) {
    const scope = planScope([file], all);
    assert.equal(scope.fullTest, true);
    assert.equal(scope.needInvariants, true);
    assert.deepEqual(scope.requiredE2e, ["web", "desktop"]);
  }
  const missing = planScope(
    ["scripts/backup.mjs"],
    ["test/integration/storage/backup-cli.test.mjs"],
  );
  assert.deepEqual(missing.unmatchedTargets, ["test/integration/storage/session-backup.test.mjs"]);
  assert.equal(planScope(["scripts/unknown.mjs"], all).fullTest, true);
});

test("零通过用例（全跳过或无摘要）失败，识别彩色 Node、TAP 和 Playwright 统计", () => {
  const stage = (name, output) =>
    finalizeStage(name, { ok: true, output, status: 0, durationMs: 1 }, () => [], "fail");
  for (const [name, output] of [
    ["test", "ℹ tests 0\nℹ pass 0"],
    ["test", "# pass 0"],
    ["e2e-web", "0 passed"],
    ["e2e-desktop", "1 skipped"],
    ["test", ""],
  ]) {
    const result = stage(name, output);
    assert.equal(result.stage.ok, false);
    assert.equal(result.findings[0].code, "NO_TEST_PASSED");
  }
  assert.equal(stage("test", "\x1b[32mℹ pass 2\x1b[0m").stage.ok, true);
  assert.equal(stage("test", "# pass 1").stage.ok, true);
  assert.equal(stage("e2e-web", "  7 passed (8.0s)").stage.ok, true);
});

test("构建门禁：区分仅源码、Web 与桌面，残留 CSS 不替代入口 HTML 引用", async () => {
  await withTempDir("zz-inv-targets-", async (dir) => {
    const write = (rel, content = "stub") => {
      const file = path.join(dir, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    };
    assert.equal(runInvariants(dir, []).filter((f) => f.code === "SOURCE_MISSING").length, 2);
    const app = "apps/desktop/";
    write(
      app + "src/renderer/styles/index.css",
      '@layer primitives,layout,features; @import "@zhizhang/ui/components.css" layer(primitives);',
    );
    write(app + "src/renderer/app/App.tsx");
    assert.deepEqual(runInvariants(dir, []), []);
    assert.ok(runInvariants(dir).some((f) => f.code === "ARTIFACT_MISSING"));
    write(
      app + "out/web/index.html",
      '<link rel="stylesheet" href="/assets/studio-expected.css"><script src="/assets/index-ok.js"></script>',
    );
    const css =
      "@layer primitives,layout,features; @layer primitives{} @layer layout{} @layer features{}";
    write(app + "out/web/assets/index-old.css", css);
    write(app + "out/web/assets/index-ok.js");
    write(app + "out/worker/docx-worker.js");
    write(app + "out/server/web-server.mjs");
    write("packages/fanqie/dist/mcp/zhizhang-mcp.mjs");
    assert.ok(runInvariants(dir, ["web"]).some((f) => f.code === "ENTRY_MISSING"));
    write(app + "out/web/assets/studio-expected.css", css);
    assert.deepEqual(runInvariants(dir, ["web"]), []);
    assert.ok(runInvariants(dir, ["desktop"]).some((f) => f.file.endsWith("preload.cjs")));
    assert.ok(runInvariants(dir, ["fake"]).some((f) => f.code === "UNKNOWN_TARGET"));
  });
});
