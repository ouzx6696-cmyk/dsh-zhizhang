/** 清理本地构建产物、tsbuildinfo 与缓存目录（默认保留 apps/desktop/release，传 --release 可一并清理）。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const includeRelease = args.includes("--release") || args.includes("--all");

function dirSize(targetPath) {
  let stat;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return 0;
  }
  if (stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    total += dirSize(path.join(targetPath, entry.name));
  }
  return total;
}

const targets = [
  ".cache/maintain",
  "test-results",
  "playwright-report",
  ".cache/desktop.tsbuildinfo",
  "apps/desktop/out",
  "apps/desktop/resources",
  "apps/desktop/node_modules/.cache",
  "apps/desktop/node_modules/.vite",
  "apps/desktop/node_modules/.vite-temp",
];

const packagesDir = path.join(ROOT, "packages");
if (fs.existsSync(packagesDir)) {
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    targets.push(`packages/${entry.name}/dist`, `packages/${entry.name}/tsconfig.tsbuildinfo`);
  }
}

if (includeRelease) {
  targets.push("apps/desktop/release", "release-artifacts");
}

const removed = [];
let totalBytes = 0;

for (const rel of targets) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const bytes = dirSize(full);
  fs.rmSync(full, { recursive: true, force: true });
  removed.push(rel);
  totalBytes += bytes;
}

const desktopNodeModules = path.join(ROOT, "apps/desktop/node_modules");
if (fs.existsSync(desktopNodeModules) && fs.readdirSync(desktopNodeModules).length === 0) {
  fs.rmdirSync(desktopNodeModules);
  removed.push("apps/desktop/node_modules");
}

if (removed.length === 0) {
  console.log("没有需要清理的构建或缓存产物。");
} else {
  for (const rel of removed) {
    console.log(`  - ${rel}`);
  }
  const mb = (totalBytes / 1024 / 1024).toFixed(2);
  console.log(`已清理 ${removed.length} 项产物/缓存，释放 ${mb} MB。`);
}

if (!includeRelease && fs.existsSync(path.join(ROOT, "apps/desktop/release"))) {
  console.log(
    "提示：已保留 apps/desktop/release（如需一并清理请运行 npm run clean -- --release）。",
  );
}
