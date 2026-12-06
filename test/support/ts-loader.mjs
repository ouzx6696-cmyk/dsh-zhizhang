import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

const ROOT = process.cwd();
const CACHE = process.env.ZHIZHANG_TEST_CACHE || path.join(os.tmpdir(), "zhizhang-test-ts-shared");
const compiled = new Map();
const pkgExports = new Map();

function readPkgExports(name) {
  if (!pkgExports.has(name)) {
    const pkgPath = path.join(ROOT, "packages", name, "package.json");
    const parsed = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
    pkgExports.set(name, parsed.exports ?? {});
  }
  return pkgExports.get(name);
}

function resolveSource(specifier, from) {
  if (specifier.startsWith("@zhizhang/")) {
    const [name, ...parts] = specifier.slice("@zhizhang/".length).split("/");
    const target = readPkgExports(name)[parts.length ? `./${parts.join("/")}` : "."];
    if (typeof target === "string") return path.resolve(ROOT, "packages", name, target);
    const entry = path.join(ROOT, "packages", name, "src", ...parts);
    if (fs.existsSync(`${entry}.ts`)) return `${entry}.ts`;
    return path.join(entry, "index.ts");
  }
  return path.resolve(path.dirname(from), specifier).replace(/\.js$/, ".ts");
}

function writeAtomic(target, contents) {
  if (fs.existsSync(target)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, contents);
  try {
    fs.renameSync(tmp, target);
  } catch {
    fs.rmSync(tmp, { force: true });
  }
}

function compile(source) {
  if (source.endsWith(".json")) return source;
  if (compiled.has(source)) return compiled.get(source);
  const raw = fs.readFileSync(source, "utf8");
  const digest = createHash("sha256").update(`${source}\0${raw}`).digest("hex").slice(0, 12);
  const relSlug = path
    .relative(ROOT, source)
    .replace(/[^\w.-]+/g, "_")
    .replace(/\.ts$/, "");
  const output = path.join(CACHE, "ts", `${relSlug}-${digest}.mjs`);
  compiled.set(source, output);
  if (fs.existsSync(output)) {
    const deps = [...raw.matchAll(/from\s+["']([^"']+)["']/g)];
    for (const m of deps) {
      if (!m[1].startsWith("node:")) compile(resolveSource(m[1], source));
    }
    return output;
  }
  const { code } = transformSync(raw, {
    loader: "ts",
    format: "esm",
    target: "node24",
  });
  const rewritten = code.replace(
    /(from\s+["'])([^"']+)(["'])/g,
    (match, prefix, specifier, suffix) => {
      if (specifier.startsWith("node:")) return match;
      return `${prefix}${pathToFileURL(compile(resolveSource(specifier, source))).href}${suffix}`;
    },
  );
  writeAtomic(output, rewritten);
  return output;
}

export function importTs(relativePath) {
  return import(pathToFileURL(compile(path.resolve(ROOT, relativePath))).href);
}
