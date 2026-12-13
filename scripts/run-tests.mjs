import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(HERE_FILE), "..");

export const TEST_DIRS = ["test/unit", "test/contract", "test/integration"];
export const TEST_IMPORT_ARGS = ["--import", "./test/support/register-ts.mjs"];

function walkTestFiles(absDir, rootDir, out) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      walkTestFiles(abs, rootDir, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
      out.push(path.relative(rootDir, abs).replace(/\\/g, "/"));
    }
  }
}

export function discoverTests(rootDir = ROOT, dirs = TEST_DIRS) {
  const found = [];
  for (const dir of dirs) {
    const previous = found.length;
    walkTestFiles(path.resolve(rootDir, dir), rootDir, found);
    if (found.length === previous) throw new Error(`测试目录未发现用例文件：${dir}`);
  }
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function main() {
  const args = process.argv.slice(2);
  const selectedDirs = [];
  let coverage = false;
  const filters = [];

  for (const arg of args) {
    if (arg === "--unit") selectedDirs.push("test/unit");
    else if (arg === "--contract") selectedDirs.push("test/contract");
    else if (arg === "--integration") selectedDirs.push("test/integration");
    else if (arg === "--coverage") coverage = true;
    else if (!arg.startsWith("-")) filters.push(arg.toLowerCase());
  }

  const dirs = selectedDirs.length > 0 ? selectedDirs : TEST_DIRS;
  let tests = discoverTests(ROOT, dirs);
  if (filters.length > 0) {
    tests = tests.filter((file) => filters.some((f) => file.toLowerCase().includes(f)));
  }

  if (tests.length === 0) {
    console.error("未找到匹配的测试文件。");
    process.exit(1);
  }

  const nodeArgs = [
    ...TEST_IMPORT_ARGS,
    ...(coverage ? ["--experimental-test-coverage"] : []),
    "--test",
    ...tests,
  ];
  execFileSync(process.execPath, nodeArgs, { cwd: ROOT, stdio: "inherit" });
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE_FILE) {
  main();
}
