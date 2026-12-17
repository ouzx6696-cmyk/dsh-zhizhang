import assert from "node:assert/strict";
import test from "node:test";
import {
  checkWorkspaceDependencies,
  analyzeSourceAst,
  checkModuleSpecifier,
} from "../../../scripts/guard-ast.mjs";

import {
  checkReleaseVersions,
  readProject,
  projectDependencies,
} from "../../../scripts/guard-project.mjs";
import { REPO_ROOT } from "../../support/harness.mjs";

const PKG_EXPORTS = new Map([
  ["@zhizhang/core", new Set([".", "./fs", "./errors", "./locks"])],
  ["@zhizhang/fanqie", new Set([".", "./commands", "./bible"])],
  ["@zhizhang/toutiao", new Set([".", "./commands", "./rules"])],
  ["@zhizhang/ui", new Set([".", "./copy", "./primitives", "./notify"])],
]);

test("AST 守卫：拦截所有 any / 非空断言 / 明确赋值 / 非常量断言绕过，且忽略注释", () => {
  const bypasses = [
    ["type X = any;", { anyCount: 1 }],
    ["async function f(): Promise<any> { return 1; }", { anyCount: 1 }],
    ["const m: Record<string, any> = {};", { anyCount: 1 }],
    ["type U = any | string;", { anyCount: 1 }],
    ["const v = foo![0];", { nonNullCount: 1 }],
    ["const v = a.b!.c();", { nonNullCount: 1 }],
    ["class C { prop!: string; }", { defAssignCount: 1 }],
    ["let x!: number;", { defAssignCount: 1 }],
    ["const a = x as string;", { asCount: 1, doubleCastCount: 0 }],
    ["const b = <string>x;", { asCount: 1, doubleCastCount: 0 }],
    ["const d = x as unknown as string;", { asCount: 2, doubleCastCount: 1 }],
    ["const c = { k: 1 } as const;", { asCount: 0, doubleCastCount: 0 }],
    [
      "// type X = any; foo![0]; x as string; throw new Error('ok')",
      { anyCount: 0, nonNullCount: 0, asCount: 0, rawErrorCount: 0 },
    ],
  ];

  for (const [src, expected] of bypasses) {
    const res = analyzeSourceAst("sample.ts", src);
    for (const [k, v] of Object.entries(expected)) {
      assert.equal(res[k], v, `sample failed for ${k}: ${src}`);
    }
  }
});

test("AST 守卫：拦截多行/空白/括号包裹的 throw new Error 与业务规则常量重复定义", () => {
  const errRes = analyzeSourceAst(
    "packages/core/src/sample.ts",
    `
    // throw new Error("comment ignored");
    export function bad() {
      throw /* comment */ new
        Error("multiline");
    }
    export function bad2() {
      throw (new globalThis.Error("wrapped"));
    }
    export function bad3() {
      throw Error("no-new");
    }
    `,
  );
  assert.equal(errRes.rawErrorCount, 3);

  const dupRes = analyzeSourceAst(
    "apps/desktop/src/renderer/Dup.tsx",
    `
    const PASS_SCORE = 84;
    const ARTICLE_STATUSES = ["draft"];
    export const label = "中文文案允许就近写在 JSX";
    `,
  );
  assert.deepEqual(dupRes.duplicateRuleConstants, ["PASS_SCORE"]);
  assert.deepEqual(dupRes.duplicateStatusConstants, ["ARTICLE_STATUSES"]);
});

test("AST 守卫：拦截深层 src、未导出子路径、跨包相对逃逸、import() 与 import type 绕过", () => {
  const dynamicAst = analyzeSourceAst(
    "packages/fanqie/src/bad.ts",
    `
    import { x } from "@zhizhang/core/src/fs/read.js";
    import type { Y } from "@zhizhang/core/secret";
    type Z = import("../../toutiao/src/index.js").Foo;
    export async function load() {
      await import(\`@zhizhang/core/src/fs/atomic.js\`);
      await import("@zhizhang/core/src/fs/hash.js", { with: { type: "json" } });
      return import("@earendil-works/pi-ai");
    }
    import reqBypass = require("@zhizhang/core/src/fs/sandbox.js");
    `,
  );
  assert.equal(dynamicAst.specifiers.length, 7);
  assert.equal(dynamicAst.runtimeSpecifiers.length, 5);

  const violations = dynamicAst.specifiers.flatMap((spec) =>
    checkModuleSpecifier("packages/fanqie/src/bad.ts", spec, PKG_EXPORTS),
  );
  assert.ok(violations.some((m) => m.includes("[G-facade]") && m.includes("/src/")));
  assert.ok(violations.some((m) => m.includes("[G-facade]") && m.includes("Unexported subpath")));
  assert.ok(violations.some((m) => m.includes("[G-facade]") && m.includes("Cross-package")));
  assert.ok(violations.some((m) => m.includes("[G-pi]")));

  assert.deepEqual(
    checkModuleSpecifier("packages/fanqie/src/ok.ts", "@zhizhang/core/fs", PKG_EXPORTS),
    [],
  );

  const appErrs = checkModuleSpecifier(
    "apps/desktop/src/renderer/features/foo.tsx",
    "../../main/services/config.js",
    PKG_EXPORTS,
  );
  assert.ok(appErrs.some((m) => m.includes("[G-app]")));

  const coreErrs = [
    ...checkModuleSpecifier("packages/core/src/a.ts", "esbuild", PKG_EXPORTS),
    ...checkModuleSpecifier("packages/core/src/a.ts", "../../fanqie/src/b.ts", PKG_EXPORTS),
  ];
  assert.ok(coreErrs.some((m) => m.includes("[G-core]") && m.includes("esbuild")));
  assert.ok(coreErrs.some((m) => m.includes("[G-core]") && m.includes("escapes")));

  const agentErrs = [
    ...checkModuleSpecifier("packages/agent/src/a.ts", "@earendil-works/pi-ai", PKG_EXPORTS),
    ...checkModuleSpecifier("packages/agent/src/a.ts", "../../fanqie/src/index.ts", PKG_EXPORTS),
  ];
  assert.ok(agentErrs.some((m) => m.includes("[G-agent]") && m.includes("pi-ai")));
  assert.ok(agentErrs.some((m) => m.includes("[G-agent]") && m.includes("escapes")));
  assert.deepEqual(
    checkModuleSpecifier("packages/agent/src/ok.ts", "@zhizhang/core/fs", PKG_EXPORTS),
    [],
  );
  assert.deepEqual(
    checkModuleSpecifier("packages/agent/src/ok.ts", "node:crypto", PKG_EXPORTS),
    [],
  );
});

test("工作区依赖：宿主组合、模式与 Agent 并列；未声明、跨层或反向依赖均失败", () => {
  const deps = projectDependencies(readProject(REPO_ROOT).packages);
  assert.deepEqual(checkWorkspaceDependencies(deps), []);
  const check = (dir, spec) =>
    checkModuleSpecifier(dir + "/src/example.ts", spec, PKG_EXPORTS, deps);
  for (const module of ["core", "fanqie", "toutiao", "agent", "ui"]) {
    assert.deepEqual(check("apps/desktop", "@zhizhang/" + module), []);
  }
  for (const dir of ["packages/fanqie", "packages/toutiao", "packages/ui"]) {
    assert.deepEqual(check(dir, "@zhizhang/core"), []);
    assert.ok(check(dir, "@zhizhang/agent").some((e) => e.includes("[G-layer]")));
    assert.ok(check(dir, "../../../apps/desktop/src/module").some((e) => e.includes("[G-layer]")));
  }
  assert.ok(check("packages/ui", "node:fs").some((e) => e.includes("[G-layer]")));
  assert.ok(check("apps/desktop", "not-a-dependency").some((e) => e.includes("not declared")));
  const bad = analyzeSourceAst("x.ts", 'const foo = require("@zhizhang/fanqie");');
  assert.deepEqual(bad.specifiers, ["@zhizhang/fanqie"]);
  deps.get("packages/agent").add("@zhizhang/fanqie");
  assert.ok(checkWorkspaceDependencies(deps).some((e) => e.includes("packages/agent")));
});

test("发行版本：根、工作区、锁文件、运行时和更新日志须同版，磁盘和技能版本独立", () => {
  const project = readProject(REPO_ROOT);
  assert.deepEqual(checkReleaseVersions(project), []);
  const expected = project.packages.get("").version;
  const lock = project.lock ?? {
    version: expected,
    packages: Object.fromEntries(
      [...project.packages.keys()].map((dir) => [dir, { version: expected }]),
    ),
  };
  project.lock = lock;
  assert.deepEqual(checkReleaseVersions(project), []);
  project.lock.packages["packages/ui"].version = "0.0.1";
  project.lock.version = "0.0.2";
  project.coreVersion = undefined;
  project.changeVersion = "0.0.3";
  project.packages.get("apps/desktop").version = "0.0.4";
  const mismatches = checkReleaseVersions(project);
  assert.equal(mismatches.length, 5);
  assert.ok(mismatches.every((e) => e.startsWith("[G-version]")));
});
