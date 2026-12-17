import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

const TS_EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx", ".js"];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function buildWorkspaceMap() {
  const map = new Map();
  const packagesDir = path.join(REPO_ROOT, "packages");
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(packagesDir, entry.name);
    const pkgJsonPath = path.join(pkgDir, "package.json");
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    if (typeof pkg.name !== "string") continue;
    map.set(pkg.name, { dir: pkgDir, exports: pkg.exports ?? {} });
  }
  return map;
}

const WORKSPACE_PACKAGES = buildWorkspaceMap();

function resolveWorkspaceSpecifier(specifier) {
  for (const [name, info] of WORKSPACE_PACKAGES) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const subpath = specifier === name ? "." : `./${specifier.slice(name.length + 1)}`;
    const target = info.exports[subpath];
    if (typeof target === "string") {
      const resolved = path.resolve(info.dir, target);
      if (fs.existsSync(resolved)) return resolved;
    }
  }
  return undefined;
}

function tryResolveFile(basePath, exts) {
  for (const ext of exts) {
    const candidate = `${basePath}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@zhizhang/")) {
      const resolved = resolveWorkspaceSpecifier(specifier);
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    const parent = context.parentURL;
    if (
      parent?.startsWith("file:") &&
      !parent.includes("/node_modules/") &&
      (specifier.startsWith(".") || specifier.startsWith("file:"))
    ) {
      const cleanSpec = specifier.split(/[?#]/)[0];
      const baseDir = path.dirname(fileURLToPath(parent));
      const target = specifier.startsWith("file:")
        ? fileURLToPath(cleanSpec)
        : path.resolve(baseDir, cleanSpec);

      if (cleanSpec.endsWith(".js") && !fs.existsSync(target)) {
        const hit = tryResolveFile(target.slice(0, -3), [".ts", ".tsx"]);
        if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
      } else if (path.extname(target) === "") {
        const hit = tryResolveFile(target, TS_EXTS);
        if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (
      url.startsWith("file:") &&
      !url.includes("/node_modules/") &&
      (url.endsWith(".ts") || url.endsWith(".tsx"))
    ) {
      const filePath = fileURLToPath(url);
      const code = fs.readFileSync(filePath, "utf8");
      const result = transformSync(code, {
        loader: url.endsWith(".tsx") ? "tsx" : "ts",
        format: "esm",
        target: "node24",
        sourcefile: filePath,
        sourcemap: "inline",
        jsx: "automatic",
      });
      return { format: "module", source: result.code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
