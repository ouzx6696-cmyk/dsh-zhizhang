/**
 * 维护层作用域规划：将 git 改动 / 监听文件精准映射到最小必测集合与增量检查清单。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const IGNORE_PREFIXES = [
  "node_modules/",
  ".cache/",
  "apps/desktop/out/",
  "apps/desktop/release/",
  "apps/desktop/resources/",
  "test-results/",
  "playwright-report/",
];

const toPosix = (p) => p.replace(/\\/g, "/");

export function listAllTestFiles(rootDir) {
  const out = [];
  for (const dir of ["test/unit", "test/engine"]) {
    const full = path.join(rootDir, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full).sort()) {
      if (name.endsWith(".test.mjs")) out.push(`${dir}/${name}`);
    }
  }
  return out;
}

function unquoteGitPath(raw) {
  const s = raw.trim();
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

export function readChangedFiles(rootDir, baseRef) {
  const set = new Set();
  const statusOut = execFileSync(
    "git",
    ["-c", "core.quotepath=false", "status", "--porcelain", "-uall"],
    {
      cwd: rootDir,
      encoding: "utf8",
    },
  );
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const raw = line.slice(3);
    const arrow = raw.indexOf(" -> ");
    const file = unquoteGitPath(arrow >= 0 ? raw.slice(arrow + 4) : raw);
    if (file) set.add(toPosix(file));
  }
  if (baseRef) {
    const diffOut = execFileSync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--name-only", `${baseRef}...HEAD`],
      {
        cwd: rootDir,
        encoding: "utf8",
      },
    );
    for (const line of diffOut.split(/\r?\n/)) {
      if (line.trim()) set.add(toPosix(line.trim()));
    }
  }
  return [...set].filter((f) => !IGNORE_PREFIXES.some((prefix) => f.startsWith(prefix))).sort();
}

const PACKAGE_RULES = [
  {
    match: (f) => /^test\/(?:unit|engine)\/[^/]+\.test\.mjs$/.test(f),
    tests: (f) => [f],
  },
  {
    match: (f) => f.startsWith("packages/core/"),
    tests: () => ["core", "guard", "index-db", "core-storage-and-locks", "desktop-app"],
  },
  {
    match: (f) => f.startsWith("packages/agent/"),
    tests: () => ["agent-and-pi", "assistant-tools", "desktop-app", "guard"],
  },
  {
    match: (f) => f.startsWith("packages/fanqie/"),
    tests: () => ["fanqie", "index-db", "fanqie-engine", "assistant-tools", "desktop-app"],
  },
  {
    match: (f) => f.startsWith("packages/toutiao/"),
    tests: () => ["toutiao", "toutiao-engine", "assistant-tools", "desktop-app"],
  },
  {
    match: (f) => f.startsWith("packages/ui/"),
    tests: () => ["ui-and-tokens", "renderer-state-and-blindspots"],
  },
  {
    match: (f) => f.startsWith("packages/workbench/"),
    tests: () => [
      "workbench-and-editor",
      "network-and-drafts",
      "core",
      "renderer-state-and-blindspots",
    ],
  },
  {
    match: (f) => f.startsWith("apps/desktop/src/session/"),
    tests: () => ["agent-and-pi", "assistant-tools", "desktop-app"],
  },
  {
    match: (f) => f.startsWith("apps/desktop/src/server/"),
    tests: () => ["web-and-security"],
  },
  {
    match: (f) => f.startsWith("apps/desktop/src/renderer/"),
    tests: () => ["renderer-state-and-blindspots", "workbench-and-editor", "ui-and-tokens"],
  },
  {
    match: (f) =>
      f.startsWith("apps/desktop/src/main/") || f.startsWith("apps/desktop/src/shared/"),
    tests: () => [
      "desktop-app",
      "core-storage-and-locks",
      "web-and-security",
      "assistant-tools",
      "workbench-and-editor",
    ],
  },
  {
    match: (f) => /^apps\/desktop\/src\/[^/]+\.ts$/.test(f),
    tests: (f) =>
      f.endsWith("/network.ts")
        ? ["network-and-drafts", "web-and-security"]
        : ["desktop-app", "web-and-security", "workbench-and-editor"],
  },
  { match: (f) => f.startsWith("scripts/guard"), tests: () => ["guard"] },
  { match: (f) => f.startsWith("scripts/maintain"), tests: () => ["maintain"] },
  { match: (f) => f === "scripts/backup.mjs", tests: () => ["network-and-drafts"] },
];

const FULL_SUITE_TRIGGER = (f) =>
  f === "package.json" ||
  f.endsWith("/package.json") ||
  /^tsconfig/.test(path.basename(f)) ||
  f.startsWith("test/support/");

export function planScope(changedFiles, allTests, rootDir) {
  const byStem = new Map();
  for (const t of allTests) {
    const stem = path.basename(t, ".test.mjs");
    byStem.set(stem, t);
  }
  let fullSuite = false;
  const matchedTests = new Set();
  let needAssets = false;
  let needInvariants = false;
  const lintFiles = [];
  const prettierFiles = [];

  for (const raw of changedFiles) {
    const f = toPosix(raw);
    const exists = !rootDir || fs.existsSync(path.join(rootDir, f));
    if (exists) {
      if (/\.(?:ts|tsx|mjs|js)$/.test(f)) lintFiles.push(f);
      if (/\.(?:ts|tsx|mjs|js|css|json|md)$/.test(f)) prettierFiles.push(f);
    }
    if (
      /^packages\/[^/]+\/skills\//.test(f) ||
      f === "scripts/assets.mjs" ||
      f === "assets/sources.json" ||
      f === "assets/manifest.json"
    ) {
      needAssets = true;
    }
    if (
      f.startsWith("apps/desktop/src/renderer/") ||
      f.startsWith("packages/ui/") ||
      f.startsWith("packages/workbench/") ||
      /^apps\/desktop\/.*vite/.test(f) ||
      f === "scripts/maintain/invariants.mjs"
    ) {
      needInvariants = true;
    }
    if (FULL_SUITE_TRIGGER(f)) {
      fullSuite = true;
      continue;
    }
    for (const rule of PACKAGE_RULES) {
      if (!rule.match(f)) continue;
      for (const hit of rule.tests(f)) {
        const resolved = hit.endsWith(".test.mjs") ? hit : byStem.get(hit);
        if (resolved) matchedTests.add(resolved);
      }
    }
  }

  return {
    changedFiles: [...changedFiles].map(toPosix),
    fullSuite,
    tests: fullSuite ? [...allTests] : [...matchedTests].sort(),
    needAssets,
    needInvariants,
    lintFiles: [...new Set(lintFiles)].sort(),
    prettierFiles: [...new Set(prettierFiles)].sort(),
  };
}
