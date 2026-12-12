/**
 * 维护层报错解析与汇总器：将 tsc / eslint / prettier / guard / test / playwright 输出归一化并去重。
 */
import fs from "node:fs";
import path from "node:path";

const normFile = (raw, rootDir) => {
  if (!raw) return undefined;
  const resolved = path.isAbsolute(raw) ? path.relative(rootDir, raw) : raw;
  return resolved.replace(/\\/g, "/").replace(/^\.\//, "");
};

export function parseTscOutput(text, rootDir = process.cwd()) {
  const out = [];
  const re = /^([^\r\n(]+)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;
  for (const line of text.split(/\r?\n/)) {
    const m = re.exec(line.trim());
    if (!m) continue;
    out.push({
      category: "type",
      severity: m[4] === "warning" ? "warning" : "error",
      code: m[5],
      file: normFile(m[1], rootDir),
      line: Number(m[2]),
      col: Number(m[3]),
      message: m[6].trim(),
    });
  }
  return out;
}

export function parseEslintOutput(text, rootDir = process.cwd()) {
  const out = [];
  let curFile;
  const issueRe = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)\s{2,}(\S+)\s*$/;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[A-Za-z]:\\|^\//.test(line) && !line.startsWith(" ")) {
      curFile = normFile(trimmed, rootDir);
      continue;
    }
    const m = issueRe.exec(line);
    if (!m) continue;
    out.push({
      category: "lint",
      severity: m[3] === "warning" ? "warning" : "error",
      code: m[5],
      ...(curFile ? { file: curFile } : {}),
      line: Number(m[1]),
      col: Number(m[2]),
      message: m[4].trim(),
    });
  }
  return out;
}

export function parsePrettierOutput(text, rootDir = process.cwd()) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\[warn\]\s+([^\r\n]+\.(?:ts|tsx|mjs|js|css|json|md))\s*$/.exec(line.trim());
    if (!m) continue;
    const file = normFile(m[1], rootDir);
    out.push({
      category: "format",
      severity: "error",
      code: "PRETTIER_FORMAT",
      file,
      message: `代码格式不符合 Prettier 规范（可运行 npx prettier --write ${file}）`,
    });
  }
  return out;
}

export function parseGuardOutput(text) {
  const out = [];
  const fileExtractRe = /([A-Za-z0-9_./-]+\.(?:ts|tsx|css|mjs|js|md|json))/;
  let section = null;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "Guard hints:") {
      section = "hints";
      continue;
    }
    if (trimmed === "Guard failed:") {
      section = "failed";
      continue;
    }
    if (trimmed.startsWith("[G-type] ") && trimmed.includes("| [G-error]")) continue;
    const m = /^\s*(?:-\s+)?(\[G-[a-z-]+\])\s+(.+)$/.exec(line);
    if (!m) continue;
    const msg = m[2].trim();
    const isWarn = section === "hints";
    const fileMatch = fileExtractRe.exec(msg);
    out.push({
      category: "guard",
      severity: isWarn ? "warning" : "error",
      code: m[1].slice(1, -1),
      ...(fileMatch ? { file: fileMatch[1] } : {}),
      message: msg,
    });
  }
  return out;
}

export function parseNodeTestOutput(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*[✖×]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/.exec(lines[i]);
    if (!m) continue;
    const name = m[1].trim();
    if (/^failing tests:$/i.test(name)) continue;
    let detail = "";
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
      const sub = lines[j].trim();
      if (sub.startsWith("error:") || sub.startsWith("AssertionError")) {
        detail = sub;
        break;
      }
    }
    out.push({
      category: "test",
      severity: "error",
      code: "NODE_TEST_FAIL",
      message: detail ? `${name} — ${detail}` : name,
    });
  }
  return out;
}

export function parsePlaywrightOutput(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:✘|\d+\))\s+\S*\s*(test\/[^\s:]+\.spec\.mjs:\d+:\d+)\s+›\s+(.+)$/.exec(line);
    if (!m) continue;
    out.push({
      category: "e2e",
      severity: "error",
      code: "E2E_FAIL",
      file: m[1].split(":")[0],
      line: Number(m[1].split(":")[1]),
      message: m[2].trim(),
    });
  }
  return out;
}

export function dedupeFindings(findings) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    const key = `${f.category}|${f.severity}|${f.code}|${f.file ?? ""}|${f.line ?? ""}|${f.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

export function formatSummary(report) {
  const lines = [];
  const stagesText = report.stages
    .map((s) => `${s.name}:${s.ok ? "OK" : "FAIL"}(${s.durationMs}ms)`)
    .join(" | ");
  lines.push(`[maintain:${report.mode}] ${stagesText}`);
  for (const stage of report.stages)
    if (stage.summary) lines.push(stage.name + " " + stage.summary);
  const errs = report.findings.filter((f) => f.severity === "error");
  const warns = report.findings.filter((f) => f.severity === "warning");
  lines.push(`错误 ${errs.length} 项 | 警告 ${warns.length} 项`);
  for (const f of [...errs, ...warns].slice(0, 30)) {
    const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : "";
    lines.push(`  [${f.severity.toUpperCase()}][${f.category}:${f.code}] ${loc}${f.message}`);
  }
  if (report.findings.length > 30) {
    lines.push(`  ... 其余 ${report.findings.length - 30} 项见 .cache/maintain/report.json`);
  }
  return lines.join("\n");
}

export function writeReport(rootDir, report) {
  const dir = path.join(rootDir, ".cache", "maintain");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.json");
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return file;
}
