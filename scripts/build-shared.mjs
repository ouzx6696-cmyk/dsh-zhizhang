import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const desktopNodeModules = path.join(repoRoot, "apps/desktop/node_modules");

const SERVER_EXTERNALS = [
  "electron",
  "electron-updater",
  "@earendil-works/*",
  "docx",
  "undici",
  "vite",
];

export async function loadVite() {
  const localVite = path.join(desktopNodeModules, "vite/dist/node/index.js");
  if (existsSync(localVite)) return import(pathToFileURL(localVite).href);
  return import("vite");
}

export function runTscBuild() {
  execFileSync(process.execPath, [path.join(repoRoot, "node_modules/typescript/bin/tsc"), "-b"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

export function buildServerBundle(
  outfile = path.join(repoRoot, "apps/desktop/out/server/web-server.mjs"),
) {
  return esbuild({
    entryPoints: [path.join(repoRoot, "apps/desktop/src/server/web-server.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    nodePaths: [desktopNodeModules],
    external: SERVER_EXTERNALS,
  });
}

export function buildDocxWorker(
  outfile = path.join(repoRoot, "apps/desktop/out/server/docx-worker.js"),
) {
  return esbuild({
    entryPoints: [path.join(repoRoot, "apps/desktop/src/docx-worker.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    nodePaths: [desktopNodeModules],
    external: ["docx"],
  });
}

export function buildMcpBundle(
  outfile = path.join(repoRoot, "packages/fanqie/dist/mcp/zhizhang-mcp.mjs"),
  extra = {},
) {
  return esbuild({
    entryPoints: [path.join(repoRoot, "packages/fanqie/src/mcp/index.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    ...extra,
  });
}
