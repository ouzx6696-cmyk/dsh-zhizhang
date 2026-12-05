#!/usr/bin/env node
/**
 * 织章本地只读 MCP Server 启动入口（番茄长篇作品）。
 * 用法：node scripts/zhizhang-mcp.mjs --work <番茄作品目录> [--library <拆书库目录>]
 */
import { existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);

function readFlag(name) {
  const idx = argv.indexOf(name);
  if (idx === -1) return undefined;
  return argv[idx + 1];
}

const workRaw = readFlag("--work") ?? process.env.ZHIZHANG_WORK;
if (!workRaw || !workRaw.trim()) {
  process.stderr.write(
    "用法：node scripts/zhizhang-mcp.mjs --work <番茄作品目录> [--library <拆书库目录>]\n",
  );
  process.exit(1);
}

const workPath = path.resolve(workRaw.trim());
if (!existsSync(workPath) || !statSync(workPath).isDirectory()) {
  process.stderr.write(`作品目录不存在或不可访问：${workPath}\n`);
  process.exit(1);
}
if (!existsSync(path.join(workPath, "work.json"))) {
  process.stderr.write(`目标目录不是有效的织章作品目录（缺少 work.json）：${workPath}\n`);
  process.exit(1);
}

const libraryRaw = readFlag("--library") ?? process.env.ZHIZHANG_LIBRARY;
const libraryRoot = libraryRaw
  ? path.resolve(libraryRaw.trim())
  : path.resolve(workPath, "..", "..", "拆书库");

function newestMtimeMs(dir) {
  let max = 0;
  if (!existsSync(dir)) return max;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      max = Math.max(max, newestMtimeMs(full));
    } else if (entry.isFile()) {
      max = Math.max(max, statSync(full).mtimeMs);
    }
  }
  return max;
}

const bundledDist = path.join(REPO_ROOT, "packages/fanqie/dist/mcp/zhizhang-mcp.mjs");
const srcLatestMtime = Math.max(
  newestMtimeMs(path.join(REPO_ROOT, "packages/fanqie/src")),
  newestMtimeMs(path.join(REPO_ROOT, "packages/core/src")),
);
let entryHref;
if (existsSync(bundledDist) && statSync(bundledDist).mtimeMs >= srcLatestMtime) {
  entryHref = pathToFileURL(bundledDist).href;
} else {
  const { build } = await import("esbuild");
  const cacheFile = path.join(os.tmpdir(), "zhizhang-mcp-cache", "fanqie-mcp.mjs");
  const tmpFile = `${cacheFile}.${process.pid}.tmp.mjs`;
  await build({
    entryPoints: [path.join(REPO_ROOT, "packages/fanqie/src/mcp/index.ts")],
    outfile: tmpFile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    logLevel: "silent",
  });
  try {
    renameSync(tmpFile, cacheFile);
    entryHref = pathToFileURL(cacheFile).href;
  } catch {
    rmSync(tmpFile, { force: true });
    entryHref = pathToFileURL(cacheFile).href;
  }
}

const { runFanqieMcpStdio } = await import(entryHref);
await runFanqieMcpStdio({
  workPath,
  ...(existsSync(libraryRoot) ? { libraryRoot } : {}),
  skillRoots: { builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") },
});
