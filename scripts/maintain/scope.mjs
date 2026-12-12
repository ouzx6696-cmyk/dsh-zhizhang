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
    match: /^scripts\/(?:guard(?:-ast)?\.mjs|any-baseline\.json)$/,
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
    tests: ["test/integration/storage/backup-cli.test.mjs"],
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
  } catch {
    return "";
  }
}

export function readChangedFiles(rootDir, baseRef) {
  const files = new Set();
  const addLines = (out) => {
    for (const raw of out.split(/\r?\n/)) {
      const norm = raw.trim().replace(/\\/g, "/");
      if (norm) files.add(norm);
    }
  };
  if (baseRef) {
    addLines(runGit(rootDir, ["diff", "--name-only", `${baseRef}...HEAD`]));
  } else {
    addLines(runGit(rootDir, ["diff", "--name-only"]));
    addLines(runGit(rootDir, ["diff", "--cached", "--name-only"]));
    addLines(runGit(rootDir, ["ls-files", "--others", "--exclude-standard"]));
  }
  return [...files].sort();
}

export function planScope(changedFiles, allTests, rootDir) {
  const normFiles = changedFiles.map((f) => String(f).replace(/\\/g, "/"));
  const testSet = new Set();
  const lintSet = new Set();
  const prettierSet = new Set();
  let needAssets = false;
  let needInvariants = false;
  let fullTest = false;

  const addMatchingTests = (target) => {
    if (target === "all") {
      fullTest = true;
      for (const t of allTests) testSet.add(t);
      return;
    }
    for (const candidate of allTests) {
      if (candidate === target || candidate.startsWith(target)) {
        testSet.add(candidate);
      }
    }
  };

  for (const file of normFiles) {
    const abs = rootDir ? path.join(rootDir, file) : file;
    const exists = !rootDir || fs.existsSync(abs);
    if (exists && CODE_EXT.test(file)) lintSet.add(file);
    if (exists && PRETTIER_EXT.test(file)) prettierSet.add(file);

    if (/^test\/(?:unit|contract|integration)\/.+\.test\.mjs$/.test(file)) {
      if (exists) testSet.add(file);
      continue;
    }

    if (
      file === "package.json" ||
      /^packages\/[^/]+\/package\.json$/.test(file) ||
      /^assets\//.test(file)
    ) {
      needAssets = true;
    }

    for (const rule of PACKAGE_RULES) {
      if (!rule.match.test(file)) continue;
      for (const target of rule.tests) addMatchingTests(target);
      if (rule.needAssets) needAssets = true;
      if (rule.needInvariants) needInvariants = true;
    }
  }

  return {
    changedFiles: normFiles,
    tests: [...testSet].sort(),
    lintFiles: [...lintSet].sort(),
    prettierFiles: [...prettierSet].sort(),
    needAssets,
    needInvariants,
    fullTest,
  };
}
