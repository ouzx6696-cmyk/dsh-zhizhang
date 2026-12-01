#!/usr/bin/env node
/**
 * 织章本地只读 MCP Server 启动入口（番茄长篇作品）。
 * 用法：node scripts/zhizhang-mcp.mjs --work <番茄作品目录> [--library <拆书库目录>]
 */
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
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

const libraryRaw = readFlag("--library") ?? process.env.ZHIZHANG_LIBRARY;
const libraryRoot = libraryRaw
  ? path.resolve(libraryRaw.trim())
  : path.resolve(workPath, "..", "..", "拆书库");

const bundledDist = path.join(REPO_ROOT, "packages/fanqie/dist/mcp/zhizhang-mcp.mjs");
let entryHref;
if (existsSync(bundledDist)) {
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
  profileRoots: { builtinDir: path.join(REPO_ROOT, "packages/fanqie/profiles") },
});
