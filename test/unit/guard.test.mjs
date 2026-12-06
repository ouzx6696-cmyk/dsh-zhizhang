import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSourceAst, checkModuleSpecifier } from "../../scripts/guard-ast.mjs";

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

  // 合法导出应零报错
  assert.deepEqual(
    checkModuleSpecifier("packages/fanqie/src/ok.ts", "@zhizhang/core/fs", PKG_EXPORTS),
    [],
  );

  // [G-app] session/renderer 相对路径导入 main/ 必拦截
  const appErrs = checkModuleSpecifier(
    "apps/desktop/src/renderer/features/foo.tsx",
    "../../main/services/config.js",
    PKG_EXPORTS,
  );
  assert.ok(appErrs.some((m) => m.includes("[G-app]")));

  // [G-core] packages/core/src 禁止非 node: 包与相对路径逃逸
  const coreErrs = [
    ...checkModuleSpecifier("packages/core/src/a.ts", "esbuild", PKG_EXPORTS),
    ...checkModuleSpecifier("packages/core/src/a.ts", "../../fanqie/src/b.ts", PKG_EXPORTS),
  ];
  assert.ok(coreErrs.some((m) => m.includes("[G-core]") && m.includes("esbuild")));
  assert.ok(coreErrs.some((m) => m.includes("[G-core]") && m.includes("escapes")));

  // [G-agent] packages/agent/src 仅允许 node: 与 @zhizhang/core，禁止第三方依赖与跨包逃逸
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
