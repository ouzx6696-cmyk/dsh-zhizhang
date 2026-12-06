import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  checkBuildWarnings,
  checkCompiledCssBundle,
  checkCssLayerSource,
} from "../../scripts/maintain/invariants.mjs";
import {
  dedupeFindings,
  parseEslintOutput,
  parseGuardOutput,
  parseNodeTestOutput,
  parsePrettierOutput,
  parseTscOutput,
} from "../../scripts/maintain/parsers.mjs";
import { listAllTestFiles, planScope } from "../../scripts/maintain/scope.mjs";
import { importBundle } from "../support/bundle.mjs";
import { withTempDir } from "../support/fixtures.mjs";

const ROOT = process.cwd();
const desk = await importBundle("test/support/desktop-entry.ts");

test("maintain parsers 正确解析并去重 tsc / eslint / prettier / guard / node:test 报错", () => {
  const tsc = parseTscOutput(
    "apps/desktop/src/main/a.ts(12,5): error TS2322: Type 'string' is not assignable.",
    ROOT,
  );
  assert.equal(tsc.length, 1);
  assert.equal(tsc[0].code, "TS2322");
  assert.equal(tsc[0].line, 12);

  const eslint = parseEslintOutput(
    `${path.join(ROOT, "apps/desktop/src/renderer/App.tsx")}\n  24:9  error  Missing dep  react-hooks/rules-of-hooks\n`,
    ROOT,
  );
  assert.equal(eslint.length, 1);
  assert.equal(eslint[0].file, "apps/desktop/src/renderer/App.tsx");
  assert.equal(eslint[0].code, "react-hooks/rules-of-hooks");

  const prettier = parsePrettierOutput("[warn] scripts/maintain.mjs");
  assert.equal(prettier[0].file, "scripts/maintain.mjs");

  const guard = parseGuardOutput(
    "[G-type] any=0, !=0, !=:0, as=14 | [G-error] main=0 | [G-exports] unused=0\nGuard hints:\n  - [G-size] a.ts has 405 lines (> 400)\nGuard failed:\n  - [G-css] Raw hex color outside token file in apps/desktop/src/renderer/styles/a.css\n  - [G-browser-safe] node:fs imported in apps/desktop/src/renderer/x.ts",
  );
  assert.equal(guard.length, 3);
  assert.equal(guard[0].severity, "warning");
  assert.equal(guard[0].code, "G-size");
  assert.equal(guard[1].severity, "error");
  assert.equal(guard[1].code, "G-css");
  assert.equal(guard[1].file, "apps/desktop/src/renderer/styles/a.css");
  assert.equal(guard[2].code, "G-browser-safe");

  const nodeTest = parseNodeTestOutput(
    "  ✖ 用例失败标题 (12.4ms)\n    AssertionError [ERR_ASSERTION]: 1 !== 2",
  );
  assert.equal(nodeTest.length, 1);
  assert.match(nodeTest[0].message, /AssertionError/);

  assert.equal(dedupeFindings([...tsc, ...tsc]).length, 1);
});

test("maintain scope 根据改动文件映射最小回归测试集合", () => {
  const all = listAllTestFiles(ROOT);
  const fanqieScope = planScope(["packages/fanqie/src/commands/chapter.ts"], all);
  assert.equal(fanqieScope.fullSuite, false);
  assert.ok(fanqieScope.tests.includes("test/unit/fanqie.test.mjs"));
  assert.ok(fanqieScope.tests.includes("test/engine/fanqie-engine.test.mjs"));
  assert.equal(fanqieScope.tests.includes("test/unit/toutiao.test.mjs"), false);

  const rendererScope = planScope(["apps/desktop/src/renderer/styles/index.css"], all);
  assert.equal(rendererScope.needInvariants, true);
  assert.ok(rendererScope.tests.includes("test/unit/ui-and-tokens.test.mjs"));

  const fullScope = planScope(["package.json"], all);
  assert.equal(fullScope.fullSuite, true);
  assert.equal(fullScope.tests.length, all.length);

  assert.equal(planScope(["assets/manifest.json"], all).needAssets, true);
  assert.equal(planScope(["scripts/maintain/invariants.mjs"], all).needInvariants, true);
  assert.ok(
    planScope(["apps/desktop/src/network.ts"], all).tests.includes(
      "test/unit/network-and-drafts.test.mjs",
    ),
  );
  assert.ok(
    planScope(["apps/desktop/src/exports.ts"], all).tests.includes(
      "test/engine/desktop-app.test.mjs",
    ),
  );
});

test("maintain invariants 检测 CSS @layer 源声明、编译层序倒置与构建外置告警", () => {
  assert.deepEqual(checkCssLayerSource(ROOT), []);

  const okCss =
    "@layer primitives,layout,features;@layer primitives{.a{}}@layer layout{.c{}}@layer features{.d{}}";
  assert.deepEqual(checkCompiledCssBundle(okCss, "index.css"), []);

  const invertedCss =
    "@layer primitives,layout,features;@layer primitives{.a{}}@layer features{.d{}}@layer layout{.c{}}";
  const bad = checkCompiledCssBundle(invertedCss, "index.css");
  assert.ok(bad.some((f) => f.code === "CSS_BUNDLE_ORDER_INVERSION"));

  const warnOut =
    '[plugin rolldown:vite-resolve] Module "node:fs/promises" has been externalized for browser compatibility.\nimport "../../packages/core/src/version" without a file extension';
  const buildFindings = checkBuildWarnings(warnOut, "build-web");
  assert.equal(buildFindings.length, 2);
});

test("diagnostics.report IPC 将渲染层报错去敏写入主进程诊断日志并可随诊断包导出", async () => {
  await withTempDir("zz-diag-report-", async (base) => {
    const stateRoot = path.join(base, "state");
    const wsRoot = path.join(base, "ws");
    const exportFile = path.join(base, "diag-export.json");
    const runtime = await desk.createAppRuntime({
      stateRoot,
      initialWorkspaceRoot: wsRoot,
      backupScriptPath: path.join(ROOT, "scripts", "backup.mjs"),
      host: {
        kind: "electron",
        packaged: false,
        platform: process.platform,
        cipher: {
          available: () => true,
          encrypt: (v) => v,
          decrypt: (v) => v,
        },
        pickDirectory: async () => null,
        pickSave: async () => exportFile,
        openTextFile: async () => null,
        copyText: () => {},
        openExternal: async () => {},
        openPath: async () => {},
        runBackup: async () => {},
      },
      builtinSkillsDir: (mode) => path.join(ROOT, "packages", mode, "skills"),
      emit: () => {},
    });
    const rpc = desk.createRpcHandlers(runtime.services);
    try {
      const res = await rpc.invoke("diagnostics.report", [
        {
          source: "boundary",
          name: "TypeError",
          message: "Failed reading D:\\Users\\secret\\draft.md with key sk-1234567890abcdef",
          stack: "at Studio (D:\\zhizhang\\apps\\desktop\\src\\renderer\\App.tsx:10:5)",
        },
      ]);
      assert.equal(res.ok, true);

      const exported = await rpc.invoke("diagnostics.export", []);
      assert.equal(exported.ok, true);

      const parsed = JSON.parse(await fs.readFile(exportFile, "utf8"));
      const joinedLog = parsed.log.join("\n");
      assert.match(joinedLog, /"event":"renderer_error"/);
      assert.match(joinedLog, /"source":"boundary"/);
      assert.equal(joinedLog.includes("sk-1234567890abcdef"), false);
      assert.equal(joinedLog.includes("D:\\Users\\secret"), false);
    } finally {
      await runtime.dispose();
    }
  });
});
