/**
 * 按 Git 改动文件计算最小闭环校验与目标测试集合。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { discoverTests } from "../run-tests.mjs";

const CODE_EXT = /\.(?:[cm]?js|tsx?)$/i;
const PRETTIER_EXT = /\.(?:[cm]?js|tsx?|json|css|md)$/i;

export const PACKAGE_RULES = [
  {
    name: "release-config",
    match:
      /^(?:(?:(?:apps|packages)\/[^/]+\/)?(?:package(?:-lock)?\.json|tsconfig[^/]*\.json)|apps\/desktop\/(?:electron-builder\.yml|[^/]+\.config\.[cm]?[jt]s)|scripts\/(?:build-[^/]+|stage-desktop|verify-release|check-desktop-package)\.mjs|\.github\/workflows\/[^/]+\.yml|assets\/.*)$/,
    tests: ["all"],
    needInvariants: true,
    needAssets: true,
    e2e: ["web", "desktop"],
  },
  {
    name: "e2e",
    match: /^test\/desktop\//,
    tests: ["all"],
    needInvariants: true,
    e2e: ["web", "desktop"],
  },
  {
    name: "desktop-backup",
    match: /^apps\/desktop\/src\/main\/(?:app-runtime|services\/backup)\.ts$/,
    tests: ["test/integration/storage/session-backup.test.mjs"],
  },
  {
    name: "test-support",
    match: /^test\/support\//,
    tests: ["all"],
  },
  {
    name: "skills-assets",
    match: /^packages\/[^/]+\/skills\//,
    tests: ["test/contract/skills-and-tools.test.mjs", "test/unit/core/skills.test.mjs"],
    needAssets: true,
  },
  {
    name: "packages-ui",
    match: /^packages\/ui\//,
    tests: ["test/unit/ui/"],
    needInvariants: true,
    needAssets: true,
  },
  {
    name: "packages-core",
    match: /^packages\/core\//,
    tests: ["test/unit/core/", "test/integration/storage/", "test/contract/"],
  },
  {
    name: "packages-agent",
    match: /^packages\/agent\//,
    tests: ["test/unit/agent/", "test/integration/agent/"],
  },
  {
    name: "packages-fanqie",
    match: /^packages\/fanqie\//,
    tests: ["test/unit/fanqie/", "test/integration/fanqie/", "test/contract/"],
  },
  {
    name: "packages-toutiao",
    match: /^packages\/toutiao\//,
    tests: ["test/unit/toutiao/", "test/integration/toutiao/", "test/contract/"],
  },
  {
    name: "desktop-renderer-css",
    match: /^apps\/desktop\/src\/renderer\/.*\.css$/i,
    tests: ["test/unit/renderer/", "test/unit/ui/"],
    needInvariants: true,
    needAssets: true,
  },
  {
    name: "desktop-renderer",
    match: /^apps\/desktop\/src\/renderer\//,
    tests: ["test/unit/renderer/", "test/unit/ui/"],
  },
  {
    name: "desktop-network",
    match: /^apps\/desktop\/src\/network\.ts$/,
    tests: ["test/unit/desktop/network.test.mjs", "test/integration/desktop/"],
  },
  {
    name: "desktop-server",
    match: /^apps\/desktop\/src\/server\//,
    tests: ["test/integration/desktop/web-server-security.test.mjs"],
  },
  {
    name: "desktop-session",
    match: /^apps\/desktop\/src\/session\//,
    tests: ["test/unit/agent/", "test/integration/agent/"],
  },
  {
    name: "desktop-commands",
    match: /^apps\/desktop\/src\/main\/commands/,
    tests: [
      "test/contract/workbench-commands.test.mjs",
      "test/integration/desktop/runtime-and-rpc.test.mjs",
    ],
  },
  {
    name: "desktop-main-shared",
    match: /^apps\/desktop\/src\/(?:main|shared|preload|exports|docx-)/,
    tests: ["test/integration/desktop/", "test/contract/workbench-commands.test.mjs"],
  },
  {
    name: "scripts-guard",
    match: /^scripts\/(?:guard(?:-ast|-project)?\.mjs|any-baseline\.json)$/,
    tests: ["test/unit/tooling/guard.test.mjs"],
  },
  {
    name: "scripts-maintain",
    match: /^scripts\/maintain(?:\.mjs$|\/)/,
    tests: ["test/unit/tooling/maintain.test.mjs"],
  },
  {
    name: "scripts-backup",
    match: /^scripts\/backup\.mjs$/,
    tests: [
      "test/integration/storage/backup-cli.test.mjs",
      "test/integration/storage/session-backup.test.mjs",
    ],
  },
  {
    name: "scripts-runner-assets",
    match: /^scripts\/(?:run-tests|assets)\.mjs$/,
    tests: ["all"],
    needAssets: true,
  },
];

export function listAllTestFiles(rootDir) {
  return discoverTests(rootDir);
}

function runGit(rootDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    throw new Error(
      `Git ${args[0]} 失败：${err.stderr?.trim() || err.message}。无 Git 的源码包请运行 npm run verify。`,
      { cause: err },
    );
  }
}

function canonicalRealPath(targetPath) {
  const resolved = fs.realpathSync.native(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function readChangedFiles(rootDir, baseRef) {
  const top = runGit(rootDir, ["rev-parse", "--show-toplevel"]).trimEnd();
  if (canonicalRealPath(top) !== canonicalRealPath(rootDir)) {
    throw new Error("项目不是当前仓库根目录，不能使用外层仓库推断变更；请运行 npm run verify。");
  }
  const files = new Set();
  const add = (args) => {
    for (const file of runGit(rootDir, args).split("\0")) {
      if (file) files.add(file);
    }
  };
  const diff = ["diff", "--no-renames", "--name-only", "-z"];
  if (baseRef !== undefined) {
    if (!baseRef || baseRef.startsWith("-")) throw new Error("--base 需要有效的基线提交。");
    let commit;
    try {
      commit = runGit(rootDir, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${baseRef}^{commit}`,
      ]).trim();
    } catch (error) {
      throw new Error(
        `无效基线 ${baseRef}，请核对分支或本地提交。
${error.message}`,
        { cause: error },
      );
    }
    add([...diff, `${commit}...HEAD`, "--"]);
  } else {
    add([...diff, "--"]);
    add([...diff, "--cached", "--"]);
    add(["ls-files", "-z", "--others", "--exclude-standard"]);
  }
  return [...files].sort();
}

export function planScope(changedFiles, allTests, rootDir) {
  const normFiles = changedFiles.map((f) => String(f).replace(/\\/g, "/"));
  const testSet = new Set();
  const lintSet = new Set();
  const prettierSet = new Set();
  const requiredE2e = new Set();
  const unmatchedTargets = new Set();
  let needAssets = false;
  let needInvariants = false;
  let fullTest = false;

  const addMatchingTests = (target) => {
    if (target === "all") {
      fullTest = true;
      if (!allTests.length) unmatchedTargets.add(target);
      for (const t of allTests) testSet.add(t);
      return;
    }
    let matched = false;
    for (const candidate of allTests) {
      if (candidate === target || (target.endsWith("/") && candidate.startsWith(target))) {
        matched = true;
        testSet.add(candidate);
      }
    }
    if (!matched) unmatchedTargets.add(target);
  };

  for (const file of normFiles) {
    const abs = rootDir ? path.join(rootDir, file) : file;
    const exists = !rootDir || fs.existsSync(abs);
    if (exists && CODE_EXT.test(file)) lintSet.add(file);
    if (exists && PRETTIER_EXT.test(file)) prettierSet.add(file);

    if (/^test\/(?:unit|contract|integration)\/.+\.test\.mjs$/.test(file)) {
      addMatchingTests(exists ? file : "all");
      continue;
    }

    let covered = false;
    for (const rule of PACKAGE_RULES) {
      if (!rule.match.test(file)) continue;
      covered = true;
      for (const target of rule.tests) addMatchingTests(target);
      for (const target of rule.e2e ?? []) requiredE2e.add(target);
      if (rule.needAssets) needAssets = true;
      if (rule.needInvariants) needInvariants = true;
    }
    // 新模块未建映射时保守跑全量，不能将未命中等同于无需测试。
    if (!covered && (CODE_EXT.test(file) || /\.(?:css|html|json|ya?ml)$/i.test(file))) {
      addMatchingTests("all");
      needInvariants = true;
    }
  }

  return {
    changedFiles: normFiles,
    tests: [...testSet].sort(),
    lintFiles: [...lintSet].sort(),
    prettierFiles: [...prettierSet].sort(),
    unmatchedTargets: [...unmatchedTargets],
    requiredE2e: [...requiredE2e],
    needAssets,
    needInvariants,
    fullTest,
  };
}
