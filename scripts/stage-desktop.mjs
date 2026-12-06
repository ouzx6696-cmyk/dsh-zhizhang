import path from "node:path";
import { existsSync } from "node:fs";
import { rm, mkdir, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildDocxWorker } from "./build-shared.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = path.join(root, "apps", "desktop", "resources", "zhizhang");
await rm(out, { recursive: true, force: true });
for (const mode of ["toutiao", "fanqie"]) {
  await cp(path.join(root, "packages", mode, "skills"), path.join(out, "skills", mode), {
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
await buildDocxWorker();
console.log("桌面写作资源已准备");
