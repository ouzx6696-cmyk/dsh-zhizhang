/**
 * 维护层执行引擎：统一调度 doctor / changed / invariants / watch / logs。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { stripVTControlCharacters } from "node:util";
import path from "node:path";
import { checkBuildWarnings, runInvariants } from "./invariants.mjs";
import {
  dedupeFindings,
  formatSummary,
  parseEslintOutput,
  parseGuardOutput,
  parseNodeTestOutput,
  parsePlaywrightOutput,
  parsePrettierOutput,
  parseTscOutput,
  writeReport,
} from "./parsers.mjs";
import { TEST_IMPORT_ARGS } from "../run-tests.mjs";
import { listAllTestFiles, planScope, readChangedFiles } from "./scope.mjs";

function resolveNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("未找到 npm-cli.js 可执行入口");
}

function resolveBin(rootDir, relSegments) {
  return path.join(rootDir, "node_modules", ...relSegments);
}

function runCmd(cmd, args, cwd, extraEnv) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      shell: false,
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const append = (chunk) => {
      if (out.length < 16 * 1024 * 1024) out += chunk.toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (err) => {
      resolve({ ok: false, status: 1, durationMs: Date.now() - t0, output: String(err) });
    });
    child.on("close", (code) => {
      const status = code ?? 1;
      resolve({ ok: status === 0, status, durationMs: Date.now() - t0, output: out });
    });
  });
}

export function finalizeStage(name, res, parse, fallbackCode) {
  const output = stripVTControlCharacters(res.output);
  const parsed = parse(output);
  const isTest = name === "test" || name.startsWith("e2e-");
  const passPattern = name === "test" ? /^(?:ℹ|#) pass [1-9]\d*\b/m : /^\s*[1-9]\d* passed\b/m;
  const noTest = isTest && res.ok && !passPattern.test(output);
  if (noTest) {
    parsed.push({
      category: name,
      severity: "error",
      code: "NO_TEST_PASSED",
      message: `${name} 未检测到通过用例；请检查测试筛选范围和输出格式。`,
    });
  }
  if (!res.ok && parsed.length === 0) {
    const tail = output.trim().split(/\r?\n/).slice(-3).join(" | ");
    parsed.push({
      category: name,
      severity: "error",
      code: fallbackCode,
      message: tail || `${name} 阶段失败（退出码 ${res.status}）`,
    });
  }
  return {
    stage: {
      name,
      ok: res.ok && !noTest,
      durationMs: res.durationMs,
      ...(isTest
        ? {
            summary: output
              .split(/\r?\n/)
              .filter((line) =>
                /^(?:[ℹ#] (?:tests|pass|fail|skipped) \d+|\s*\d+ (?:passed|failed|skipped)\b)/.test(
                  line,
                ),
              )
              .join(" ")
              .trim(),
          }
        : {}),
    },
    findings: parsed,
  };
}

function finalizeReport(rootDir, mode, stages, rawFindings) {
  const findings = dedupeFindings(rawFindings);
  const errors = findings.filter((f) => f.severity === "error").length;
  const ok = stages.every((s) => s.ok) && errors === 0;
  const report = {
    at: new Date().toISOString(),
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    mode,
    ok,
    stages,
    findings,
  };
  writeReport(rootDir, report);
  console.log(formatSummary(report));
  return ok ? 0 : 1;
}

export async function runDoctor(rootDir, opts = {}) {
  const stages = [];
  const findings = [];
  const runStep = async ([name, cmd, args, parser, fallback]) =>
    finalizeStage(name, await runCmd(cmd, args, rootDir), parser, fallback);

  // tsc 先行，随后无依赖的静态检查并行执行
  const tscBin = resolveBin(rootDir, ["typescript", "bin", "tsc"]);
  const eslintBin = resolveBin(rootDir, ["eslint", "bin", "eslint.js"]);
  const prettierBin = resolveBin(rootDir, ["prettier", "bin", "prettier.cjs"]);
  const npmCli = resolveNpmCli();

  const tscRes = await runStep([
    "tsc",
    process.execPath,
    [tscBin, "-b"],
    (t) => parseTscOutput(t, rootDir),
    "TSC_FAIL",
  ]);
  stages.push(tscRes.stage);
  findings.push(...tscRes.findings);

  const parallelSteps = [
    [
      "eslint",
      process.execPath,
      [eslintBin, "--max-warnings=0", "."],
      (t) => parseEslintOutput(t, rootDir),
      "ESLINT_FAIL",
    ],
    [
      "prettier",
      process.execPath,
      [prettierBin, "--check", "."],
      (t) => parsePrettierOutput(t, rootDir),
      "PRETTIER_FAIL",
    ],
    ["guard", process.execPath, ["scripts/guard.mjs"], parseGuardOutput, "GUARD_FAIL"],
    ["assets", process.execPath, ["scripts/assets.mjs", "check"], () => [], "ASSETS_FAIL"],
  ];
  for (const r of await Promise.all(parallelSteps.map(runStep))) {
    stages.push(r.stage);
    findings.push(...r.findings);
  }

  const testRes = await runStep([
    "test",
    process.execPath,
    ["scripts/run-tests.mjs"],
    parseNodeTestOutput,
    "TEST_FAIL",
  ]);
  stages.push(testRes.stage);
  findings.push(...testRes.findings);

  const built = new Set();
  if (opts.build || opts.e2e || opts.webE2e) {
    for (const [label, script] of [
      ["build-web", "build"],
      ["build-desktop", "desktop:build"],
    ]) {
      if (label === "build-desktop" && !opts.build && !opts.e2e) continue;
      const res = await runCmd(process.execPath, [npmCli, "run", script], rootDir, {
        ZZ_DOCTOR_CHECKED: tscRes.stage.ok ? "1" : "0",
        ZZ_DOCTOR_WORKER: built.has("build-web") ? "1" : "0",
      });
      if (res.ok) built.add(label);
      const warnFindings = checkBuildWarnings(res.output, label);
      stages.push({
        name: label,
        ok: res.ok && warnFindings.length === 0,
        durationMs: res.durationMs,
      });
      findings.push(...warnFindings);
      if (!res.ok && warnFindings.length === 0) {
        findings.push({
          category: "build",
          severity: "error",
          code: "BUILD_FAIL",
          message: `${label} 失败（退出码 ${res.status}）`,
        });
      }
    }
  }

  const inv0 = Date.now();
  const targets = opts.build || opts.e2e ? ["web", "desktop"] : opts.webE2e ? ["web"] : [];
  const invFindings = runInvariants(rootDir, targets);
  stages.push({
    name: "invariants",
    ok: invFindings.length === 0,
    summary: targets.join("+") || "仅源代码",
    durationMs: Date.now() - inv0,
  });
  findings.push(...invFindings);

  if (opts.e2e || opts.webE2e) {
    for (const [name, build, config] of [
      ["e2e-web", "build-web", "playwright.web.config.mjs"],
      ["e2e-desktop", "build-desktop", "playwright.config.mjs"],
    ]) {
      if (!built.has(build) || (name === "e2e-desktop" && !opts.e2e)) continue;
      const r = finalizeStage(
        name,
        await runCmd(
          process.execPath,
          [
            resolveBin(rootDir, ["@playwright", "test", "cli.js"]),
            "test",
            "-c",
            "apps/desktop/" + config,
          ],
          rootDir,
        ),
        parsePlaywrightOutput,
        "E2E_FAIL",
      );
      stages.push(r.stage);
      findings.push(...r.findings);
    }
  }

  return finalizeReport(rootDir, "doctor", stages, findings);
}

async function runTargetedTests(rootDir, testFiles) {
  return runCmd(process.execPath, [...TEST_IMPORT_ARGS, "--test", ...testFiles], rootDir);
}

export async function runChanged(rootDir, opts = {}) {
  const stages = [];
  const findings = [];
  let scope;
  const start = Date.now();
  try {
    const changed = opts.files ?? readChangedFiles(rootDir, opts.baseRef);
    if (changed.length === 0) {
      return finalizeReport(
        rootDir,
        "changed",
        [
          {
            name: "scope",
            ok: true,
            durationMs: Date.now() - start,
            summary: "无待检文件改动，未执行测试。",
          },
        ],
        [],
      );
    }
    scope = planScope(changed, listAllTestFiles(rootDir), rootDir);
    if (scope.unmatchedTargets.length)
      throw new Error(`测试映射零命中：${scope.unmatchedTargets.join(", ")}`);
  } catch (error) {
    return finalizeReport(
      rootDir,
      "changed",
      [{ name: "scope", ok: false, durationMs: Date.now() - start }],
      [{ category: "scope", code: "CHANGE_SCOPE", severity: "error", message: error.message }],
    );
  }
  const summary = [
    `改动 ${scope.changedFiles.length} 个文件`,
    scope.tests.length ? `Node 测试 ${scope.tests.length} 份` : "仅静态检查，未执行测试",
  ];
  if (scope.requiredE2e.length)
    summary.push(
      `未运行 ${scope.requiredE2e.join("/")} E2E，需另跑 npm run maintain -- doctor --e2e`,
    );
  stages.push({
    name: "scope",
    ok: true,
    durationMs: Date.now() - start,
    summary: summary.join("；"),
  });

  const tscBin = resolveBin(rootDir, ["typescript", "bin", "tsc"]);
  const eslintBin = resolveBin(rootDir, ["eslint", "bin", "eslint.js"]);
  const prettierBin = resolveBin(rootDir, ["prettier", "bin", "prettier.cjs"]);

  const tsc = finalizeStage(
    "tsc",
    await runCmd(process.execPath, [tscBin, "-b"], rootDir),
    (t) => parseTscOutput(t, rootDir),
    "TSC_FAIL",
  );
  stages.push(tsc.stage);
  findings.push(...tsc.findings);

  const parallelJobs = [];
  if (scope.lintFiles.length > 0) {
    parallelJobs.push(
      runCmd(process.execPath, [eslintBin, "--max-warnings=0", ...scope.lintFiles], rootDir).then(
        (res) => finalizeStage("eslint", res, (t) => parseEslintOutput(t, rootDir), "ESLINT_FAIL"),
      ),
    );
  }
  if (scope.prettierFiles.length > 0) {
    parallelJobs.push(
      runCmd(process.execPath, [prettierBin, "--check", ...scope.prettierFiles], rootDir).then(
        (res) =>
          finalizeStage("prettier", res, (t) => parsePrettierOutput(t, rootDir), "PRETTIER_FAIL"),
      ),
    );
  }
  parallelJobs.push(
    runCmd(process.execPath, ["scripts/guard.mjs"], rootDir).then((res) =>
      finalizeStage("guard", res, parseGuardOutput, "GUARD_FAIL"),
    ),
  );
  if (scope.needAssets) {
    parallelJobs.push(
      runCmd(process.execPath, ["scripts/assets.mjs", "check"], rootDir).then((res) =>
        finalizeStage("assets", res, () => [], "ASSETS_FAIL"),
      ),
    );
  }
  for (const r of await Promise.all(parallelJobs)) {
    stages.push(r.stage);
    findings.push(...r.findings);
  }

  if (scope.tests.length > 0) {
    const t = finalizeStage(
      "test",
      await runTargetedTests(rootDir, scope.tests),
      parseNodeTestOutput,
      "TEST_FAIL",
    );
    stages.push(t.stage);
    findings.push(...t.findings);
  }

  if (scope.needInvariants) {
    const t0 = Date.now();
    const inv = runInvariants(rootDir, []);
    stages.push({
      name: "invariants",
      ok: inv.length === 0,
      summary: "仅源代码",
      durationMs: Date.now() - t0,
    });
    findings.push(...inv);
  }

  return finalizeReport(rootDir, "changed", stages, findings);
}

export function runInvariantsCmd(rootDir, target = "all") {
  const t0 = Date.now();
  const targets = target === "all" ? ["web", "desktop"] : target === "source" ? [] : [target];
  const merged = dedupeFindings(runInvariants(rootDir, targets));
  return finalizeReport(
    rootDir,
    "invariants",
    [
      {
        name: "invariants",
        ok: merged.length === 0,
        summary: targets.join("+") || "仅源代码",
        durationMs: Date.now() - t0,
      },
    ],
    merged,
  );
}

export function runLogs(rootDir, opts = {}) {
  const fallback = path.join(rootDir, ".cache", "web-preview", "state", "logs", "main.log");
  const candidates = opts.logPath
    ? [path.resolve(rootDir, opts.logPath)]
    : [
        ...(process.env.ZHIZHANG_STATE_ROOT
          ? [path.join(process.env.ZHIZHANG_STATE_ROOT, "logs", "main.log")]
          : []),
        fallback,
        path.join(os.homedir(), ".zhizhang", "logs", "main.log"),
      ];
  const candidate =
    candidates.find((p) => fs.existsSync(p)) ?? (opts.logPath ? candidates[0] : fallback);
  if (!fs.existsSync(candidate)) {
    console.log(`[maintain:logs] 未发现日志文件：${candidate}`);
    return 0;
  }
  const lines = fs.readFileSync(candidate, "utf8").split(/\r?\n/).filter(Boolean);
  const grouped = new Map();
  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      const isErr =
        rec.event === "renderer_error" ||
        String(rec.event).endsWith("_failed") ||
        rec.event === "settings_invalid" ||
        Boolean(rec.code);
      if (!isErr) continue;
      const key = `${rec.event}:${rec.code ?? rec.source ?? "unknown"}`;
      const prev = grouped.get(key) ?? { count: 0, lastAt: "", sample: "" };
      grouped.set(key, {
        count: prev.count + 1,
        lastAt: rec.at ?? prev.lastAt,
        sample: rec.message ?? prev.sample,
      });
    } catch {
      // 忽略损坏单行
    }
  }
  if (grouped.size === 0) {
    console.log(`[maintain:logs] ${path.relative(rootDir, candidate)} 无异常事件。`);
    return 0;
  }
  console.log(`[maintain:logs] 异常事件汇总（${grouped.size} 类）：`);
  for (const [key, info] of grouped) {
    console.log(`  ${key} ×${info.count} (${info.lastAt}) ${info.sample}`);
  }
  return 0;
}

export function runWatch(rootDir) {
  const watchRoots = ["packages", "apps/desktop/src", "scripts", "test"]
    .map((rel) => ({ rel, abs: path.join(rootDir, rel) }))
    .filter((entry) => fs.existsSync(entry.abs));
  const pending = new Set();
  let timer = null;
  let running = false;
  let queued = false;

  const flush = async () => {
    timer = null;
    if (running) {
      queued = true;
      return;
    }
    const files = [...pending];
    pending.clear();
    if (files.length === 0) return;
    running = true;
    try {
      await runChanged(rootDir, { files });
    } finally {
      running = false;
      if (queued || pending.size > 0) {
        queued = false;
        timer = setTimeout(() => void flush(), 300);
      }
    }
  };

  const watchers = watchRoots.map(({ rel, abs }) =>
    fs.watch(abs, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const norm = `${rel}/${String(filename).replace(/\\/g, "/")}`;
      if (/\/(?:node_modules|dist|out|\.cache)\/|\.tsbuildinfo$/.test(norm)) return;
      pending.add(norm);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flush(), 500);
    }),
  );

  console.log("[maintain:watch] 增量监听已启动（Ctrl+C 退出）...");
  const stop = () => {
    if (timer) clearTimeout(timer);
    for (const w of watchers) w.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return null;
}
