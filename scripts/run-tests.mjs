import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function listTests(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  return fs
    .readdirSync(full)
    .filter((name) => name.endsWith(".test.mjs"))
    .sort()
    .map((name) => path.join(relDir, name));
}

const unitTests = listTests("test/unit");
const engineTests = listTests("test/engine");
const allTests = [...unitTests, ...engineTests];

if (allTests.length === 0) {
  console.error("未发现任何自动化测试文件（test/unit/*.test.mjs 或 test/engine/*.test.mjs）");
  process.exit(1);
}

const wantCoverage = process.argv.includes("--coverage") || process.env.ZHIZHANG_COVERAGE === "1";

console.log(
  `运行自动化测试：单元测试 ${unitTests.length} 份，引擎集成测试 ${engineTests.length} 份${wantCoverage ? "（开启 V8 覆盖率）" : ""}`,
);

const cacheParent = path.join(ROOT, ".cache", "zhizhang-test");
fs.mkdirSync(cacheParent, { recursive: true });
const sharedCacheDir = fs.mkdtempSync(path.join(cacheParent, "run-"));
let exitCode;
try {
  const nodeArgs = [
    "--test",
    ...(wantCoverage
      ? [
          "--experimental-test-coverage",
          "--test-coverage-exclude=test/**",
          "--test-coverage-exclude=**/node_modules/**",
        ]
      : []),
    ...allTests,
  ];
  const res = spawnSync(process.execPath, nodeArgs, {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ZHIZHANG_TEST_CACHE: sharedCacheDir },
  });
  if (res.error) {
    console.error(`执行失败 (${process.execPath}): ${res.error.message}`);
    exitCode = 1;
  } else {
    exitCode = res.status ?? 1;
  }
} finally {
  fs.rmSync(sharedCacheDir, { recursive: true, force: true });
}
process.exit(exitCode);
