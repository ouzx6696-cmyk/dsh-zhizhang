import fs from "node:fs";
import path from "node:path";

// 应用版本、磁盘格式和技能版本分离。此规则只约束同一份产品发布。
export const WORKSPACES = [
  "apps/desktop",
  "packages/agent",
  "packages/core",
  "packages/fanqie",
  "packages/toutiao",
  "packages/ui",
];

export function readProject(rootDir) {
  const read = (file) => fs.readFileSync(path.join(rootDir, file), "utf8");
  const dirs = new Set(["", ...WORKSPACES]);
  for (const parent of ["apps", "packages"]) {
    for (const folder of fs.readdirSync(path.join(rootDir, parent), { withFileTypes: true })) {
      const dir = parent + "/" + folder.name;
      if (folder.isDirectory() && fs.existsSync(path.join(rootDir, dir, "package.json")))
        dirs.add(dir);
    }
  }
  const lockPath = path.join(rootDir, "package-lock.json");
  return {
    packages: new Map(
      [...dirs].map((dir) => [dir, JSON.parse(read(path.join(dir, "package.json")))]),
    ),
    lock: fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, "utf8")) : null,
    coreVersion: /APP_VERSION\s*=\s*"([^"]+)"/.exec(read("packages/core/src/version.ts"))?.[1],
    changeVersion: /^## (\d+\.\d+\.\d+)\s*$/m.exec(read("CHANGELOG.md"))?.[1],
  };
}

export function checkReleaseVersions({ packages, lock, coreVersion, changeVersion }) {
  const errors = [];
  const expected = packages.get("").version;
  if (typeof expected !== "string" || !/^\d+\.\d+\.\d+$/.test(expected)) {
    return ["[G-version] Invalid root version"];
  }
  const same = (label, version) => {
    if (version !== expected) {
      errors.push(`[G-version] ${label} (${version ?? "missing"}) !== package.json (${expected})`);
    }
  };
  if (lock) same("package-lock.json", lock.version);
  same("packages/core/src/version.ts APP_VERSION", coreVersion);
  same("CHANGELOG.md first release", changeVersion);
  for (const [dir, pkg] of packages) {
    if (dir) same(dir + "/package.json", pkg.version);
    if (lock) same(`package-lock.json packages["${dir}"]`, lock.packages?.[dir]?.version);
  }
  return errors;
}

export function projectDependencies(packages) {
  return new Map(
    [...packages].map(([dir, pkg]) => [
      dir,
      new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
      ]),
    ]),
  );
}
