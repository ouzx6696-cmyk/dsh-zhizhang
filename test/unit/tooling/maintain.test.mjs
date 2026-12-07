import assert from "node:assert/strict";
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
import { listAllTestFiles, PACKAGE_RULES, planScope } from "../../../scripts/maintain/scope.mjs";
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
