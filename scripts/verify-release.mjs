/** One candidate, one preparation per target. Standalone commands remain usable. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const npmCli = path.join(
  path.dirname(process.execPath),
  "node_modules",
  "npm",
  "bin",
  "npm-cli.js",
);
const electronBuilderCli = path.join(root, "node_modules", "electron-builder", "cli.js");

if (!fs.existsSync(npmCli)) {
  throw new Error(`未找到 npm-cli.js：${npmCli}`);
}
if (!fs.existsSync(electronBuilderCli)) {
  throw new Error(`未找到 electron-builder/cli.js：${electronBuilderCli}`);
}

const npm = (args, cwd = root) =>
  execFileSync(process.execPath, [npmCli, ...args], {
    cwd,
    stdio: "inherit",
  });

if (process.platform !== "win32")
  throw new Error("发行验证请在 Windows 执行，不能以 Linux 构建代替原生交付。");

npm(["run", "check"]);
npm(["run", "assets", "--", "check"]);
npm(["test"]);
npm(["run", "test:e2e:web"]);
npm(["run", "test:e2e"]);
npm(["run", "maintain", "--", "invariants"]);
execFileSync(
  process.execPath,
  [electronBuilderCli, "--win", "nsis", "zip", "--x64", "--publish", "never"],
  {
    cwd: fileURLToPath(new URL("../apps/desktop/", import.meta.url)),
    stdio: "inherit",
  },
);
execFileSync(process.execPath, ["scripts/check-desktop-package.mjs"], {
  cwd: root,
  stdio: "inherit",
});
