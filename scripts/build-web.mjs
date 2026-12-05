import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopNodeModules = path.join(repoRoot, "apps/desktop/node_modules");

function cleanStalePackageDists() {
  const pkgsRoot = path.join(repoRoot, "packages");
  if (!existsSync(pkgsRoot)) return;
  for (const entry of readdirSync(pkgsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(pkgsRoot, entry.name);
    rmSync(path.join(pkgDir, "dist"), { recursive: true, force: true });
    rmSync(path.join(pkgDir, "tsconfig.tsbuildinfo"), { force: true });
  }
}

async function loadVite() {
  const localVite = path.join(desktopNodeModules, "vite/dist/node/index.js");
  if (existsSync(localVite)) return import(pathToFileURL(localVite).href);
  return import("vite");
}

cleanStalePackageDists();
execFileSync(process.execPath, [path.join(repoRoot, "node_modules/typescript/bin/tsc"), "-b"], {
  cwd: repoRoot,
  stdio: "inherit",
});

const { build: viteBuild } = await loadVite();
await viteBuild({
  configFile: path.join(repoRoot, "apps/desktop/vite.web.config.ts"),
});

await Promise.all([
  esbuild({
    entryPoints: [path.join(repoRoot, "apps/desktop/src/server/web-server.ts")],
    outfile: path.join(repoRoot, "apps/desktop/out/server/web-server.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    nodePaths: [desktopNodeModules],
    external: ["electron", "electron-updater", "@earendil-works/*", "docx", "undici", "vite"],
  }),
  esbuild({
    entryPoints: [path.join(repoRoot, "apps/desktop/src/docx-worker.ts")],
    outfile: path.join(repoRoot, "apps/desktop/out/server/docx-worker.js"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    nodePaths: [desktopNodeModules],
    external: ["docx"],
  }),
  esbuild({
    entryPoints: [path.join(repoRoot, "packages/fanqie/src/mcp/index.ts")],
    outfile: path.join(repoRoot, "packages/fanqie/dist/mcp/zhizhang-mcp.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
  }),
]);

console.log("织章 Web 预览、MCP 与工作区构建完成");
