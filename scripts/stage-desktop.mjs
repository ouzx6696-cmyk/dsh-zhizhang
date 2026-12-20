import path from "node:path";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildDocxWorker } from "./build-shared.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = path.join(root, "apps", "desktop", "resources", "zhizhang");
await rm(out, { recursive: true, force: true });
const packagesDir = path.join(root, "packages");
for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const skillsSrc = path.join(packagesDir, entry.name, "skills");
  if (!existsSync(skillsSrc)) continue;
  await cp(skillsSrc, path.join(out, "skills", entry.name), {
    recursive: true,
  });
}
await mkdir(path.join(out, "assets"), { recursive: true });
for (const name of ["manifest.json", "sources.json"]) {
  await cp(path.join(root, "assets", name), path.join(out, "assets", name));
}
await mkdir(path.join(out, "scripts"), { recursive: true });
await cp(path.join(root, "scripts/backup.mjs"), path.join(out, "scripts/zhizhang-backup.mjs"));
await mkdir(path.join(out, "licenses"), { recursive: true });
await cp(
  path.join(root, "LICENSE"),
  path.join(out, "licenses", "MITNC-1.0-LICENSE"),
);

function resolveFontLicense(family) {
  const candidates = [
    path.join(root, "node_modules", "@fontsource", family, "LICENSE"),
    path.join(root, "apps", "desktop", "node_modules", "@fontsource", family, "LICENSE"),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(`未找到字体许可文件: @fontsource/${family}/LICENSE`);
  }
  return found;
}

for (const family of ["noto-serif-sc"]) {
  await cp(resolveFontLicense(family), path.join(out, "licenses", `${family}-LICENSE`));
}
if (
  process.env.ZZ_DOCTOR_WORKER !== "1" ||
  !existsSync(path.join(root, "apps/desktop/out/worker/docx-worker.js"))
)
  await buildDocxWorker();
console.log("桌面写作资源已准备");
