import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { analyzeSourceAst, checkModuleSpecifier } from "./guard-ast.mjs";

const ROOT = process.cwd();
const errors = [];
const warnings = [];

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "out") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isMainErrorScope(rel) {
  return (
    rel.startsWith("apps/desktop/src/main/") ||
    rel.startsWith("apps/desktop/src/server/") ||
    rel.startsWith("apps/desktop/src/session/") ||
    rel === "apps/desktop/src/network.ts" ||
    rel === "apps/desktop/src/exports.ts"
  );
}

// 1. G-exports (package.json exports map & target existence)
const pkgExportsMap = new Map();
const pkgExportTargetMap = new Map();
for (const pkgDir of fs.readdirSync(path.join(ROOT, "packages"), { withFileTypes: true })) {
  if (!pkgDir.isDirectory()) continue;
  const pkgJsonPath = path.join(ROOT, "packages", pkgDir.name, "package.json");
  if (!fs.existsSync(pkgJsonPath)) continue;
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  if (pkgJson.exports && typeof pkgJson.exports === "object") {
    const subpaths = new Set(Object.keys(pkgJson.exports));
    if (typeof pkgJson.name === "string") pkgExportsMap.set(pkgJson.name, subpaths);
    for (const [subpath, target] of Object.entries(pkgJson.exports)) {
      const targetStr =
        typeof target === "string"
          ? target
          : (target?.default ?? target?.import ?? target?.types ?? "");
      if (!targetStr || targetStr.endsWith(".css")) {
        if (targetStr && !fs.existsSync(path.join(ROOT, "packages", pkgDir.name, targetStr))) {
          errors.push(
            `[G-exports] Missing export target ${targetStr} for ${pkgJson.name} (${subpath})`,
          );
        }
        continue;
      }
      const srcCandidate = targetStr.replace(/^\.\/dist\//, "./src/").replace(/\.js$/, ".ts");
      const tsxCandidate = srcCandidate.replace(/\.ts$/, ".tsx");
      const fullBase = path.join(ROOT, "packages", pkgDir.name);
      const srcFull = path.join(fullBase, srcCandidate);
      const tsxFull = path.join(fullBase, tsxCandidate);
      const rawFull = path.join(fullBase, targetStr);
      const resolvedExportFile = fs.existsSync(srcFull)
        ? srcFull
        : fs.existsSync(tsxFull)
          ? tsxFull
          : fs.existsSync(rawFull)
            ? rawFull
            : undefined;
      if (!resolvedExportFile) {
        errors.push(
          `[G-exports] Missing export source for ${pkgJson.name} (${subpath}): ${targetStr}`,
        );
      } else if (typeof pkgJson.name === "string") {
        const importId = subpath === "." ? pkgJson.name : `${pkgJson.name}/${subpath.slice(2)}`;
        pkgExportTargetMap.set(importId, toPosix(path.relative(ROOT, resolvedExportFile)));
      }
    }
  }
}

// 2. Single-pass TypeScript AST audit for G-core / G-facade / G-layer / G-app / G-pi / G-runtime / G-copy / G-type / G-error / G-size
const allTs = [
  ...walk(path.join(ROOT, "packages"), [".ts", ".tsx"]),
  ...walk(path.join(ROOT, "apps/desktop/src"), [".ts", ".tsx"]),
];

let anyCount = 0;
let nonNullCount = 0;
let defAssignCount = 0;
let asCount = 0;
let mainRawErrorCount = 0;
const reexportedFiles = new Set();
const fileTexts = new Map();
const runtimeImportsByRel = new Map();

for (const file of allTs) {
  const txt = fs.readFileSync(file, "utf8");
  fileTexts.set(file, txt);
  const rel = toPosix(path.relative(ROOT, file));
  const ast = analyzeSourceAst(file, txt);
  runtimeImportsByRel.set(rel, ast.runtimeSpecifiers);

  if (rel.startsWith("packages/core/src/") && /\b(fanqie|toutiao)\b/.test(txt)) {
    errors.push(`[G-core] Business term found in ${rel}`);
  }

  for (const spec of ast.specifiers) {
    errors.push(...checkModuleSpecifier(rel, spec, pkgExportsMap));
  }

  for (const reexp of ast.reexports) {
    const base = path.normalize(path.join(path.dirname(file), reexp.replace(/\.js$/, "")));
    reexportedFiles.add(`${base}.ts`);
    reexportedFiles.add(`${base}.tsx`);
    reexportedFiles.add(path.join(base, "index.ts"));
    reexportedFiles.add(path.join(base, "index.tsx"));
  }

  if (ast.hasWriterBridge) {
    errors.push(`[G-runtime] Runtime Python dependency (writer_bridge.py) found in ${rel}`);
  }

  if (ast.jsxChineseCount > 0) {
    errors.push(`[G-copy] Chinese literal in JSX in ${rel} (${ast.jsxChineseCount} occurrence(s))`);
  }

  if (rel !== "packages/toutiao/src/rules/constants.ts" && ast.duplicateRuleConstants.length > 0) {
    errors.push(
      `[G-copy] Hardcoded business constant (${ast.duplicateRuleConstants.join(", ")}) in ${rel}; read from packages/toutiao/src/rules/constants.ts`,
    );
  }
  if (rel !== "packages/toutiao/src/domain/status.ts" && ast.duplicateStatusConstants.length > 0) {
    errors.push(
      `[G-copy] Duplicate status/ending definition (${ast.duplicateStatusConstants.join(", ")}) in ${rel}`,
    );
  }

  anyCount += ast.anyCount;
  nonNullCount += ast.nonNullCount;
  defAssignCount += ast.defAssignCount;
  asCount += ast.asCount;

  if (rel.startsWith("packages/") && ast.rawErrorCount > 0) {
    errors.push(`[G-error] Raw throw new Error() in ${rel} (${ast.rawErrorCount})`);
  } else if (isMainErrorScope(rel) && ast.rawErrorCount > 0) {
    mainRawErrorCount += ast.rawErrorCount;
    warnings.push(`[G-error] Raw throw new Error() in ${rel} (${ast.rawErrorCount})`);
  }

  const lines = txt.split(/\r?\n/);
  if (lines.length > 400) {
    warnings.push(`[G-size] ${rel} has ${lines.length} lines (> 400)`);
  }
}

const baselinePath = path.join(ROOT, "scripts/any-baseline.json");
const baseline = fs.existsSync(baselinePath)
  ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
  : null;
const REQUIRED_BASELINE_KEYS = ["any", "nonNull", "as", "mainRawError", "unusedExports"];
if (!baseline || typeof baseline !== "object") {
  errors.push("[G-type] Missing scripts/any-baseline.json");
} else {
  for (const key of REQUIRED_BASELINE_KEYS) {
    if (typeof baseline[key] !== "number" || !Number.isFinite(baseline[key]) || baseline[key] < 0) {
      errors.push(`[G-type] Invalid or missing baseline key '${key}' in scripts/any-baseline.json`);
    }
  }
}

if (typeof baseline?.any === "number" && anyCount > baseline.any) {
  errors.push(`[G-type] any count ${anyCount} exceeds baseline ${baseline.any}`);
}
if (typeof baseline?.nonNull === "number" && nonNullCount > baseline.nonNull) {
  errors.push(`[G-type] non-null (!) count ${nonNullCount} exceeds baseline ${baseline.nonNull}`);
}
if (defAssignCount > 0) {
  errors.push(`[G-type] definite assignment (!:) count ${defAssignCount} must be 0`);
}
if (typeof baseline?.as === "number" && asCount > baseline.as) {
  errors.push(`[G-type] 'as' assertion count ${asCount} exceeds baseline ${baseline.as}`);
}
if (typeof baseline?.mainRawError === "number" && mainRawErrorCount > baseline.mainRawError) {
  errors.push(
    `[G-error] main/server/session raw throw new Error() count ${mainRawErrorCount} exceeds baseline ${baseline.mainRawError}`,
  );
}

// 3. G-pack: desktop installer must not bundle out/**/*, out/web, or out/server
const builderCfgPath = path.join(ROOT, "apps/desktop/electron-builder.yml");
if (fs.existsSync(builderCfgPath)) {
  const builderCfg = fs.readFileSync(builderCfgPath, "utf8");
  if (/^\s*-\s*["']?out\/(?:\*\*\/\*|web|server)/m.test(builderCfg)) {
    errors.push(
      "[G-pack] apps/desktop/electron-builder.yml must not bundle out/**/*, out/web, or out/server",
    );
  }
}

// 4. G-exports: unreferenced non-barrel exports
const testFiles = walk(path.join(ROOT, "test"), [".mjs", ".ts"]);
const combinedCorpus = [
  ...allTs.map((f) => fileTexts.get(f) ?? ""),
  ...testFiles.map((f) => fs.readFileSync(f, "utf8")),
].join("\n");
const unusedExports = [];
for (const file of allTs) {
  const norm = path.normalize(file);
  if (file.endsWith("index.ts") || file.endsWith("index.tsx") || file.endsWith(".d.ts")) continue;
  if (reexportedFiles.has(norm)) continue;
  const txt = fileTexts.get(file) ?? "";
  for (const m of txt.matchAll(
    /^\s*export\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z_]\w*)/gm,
  )) {
    const name = m[1];
    const count = (combinedCorpus.match(new RegExp(`\\b${name}\\b`, "g")) || []).length;
    if (count <= 1) {
      unusedExports.push(`${toPosix(path.relative(ROOT, file))}:${name}`);
    }
  }
}
if (typeof baseline.unusedExports === "number" && unusedExports.length > baseline.unusedExports) {
  errors.push(
    `[G-exports] Unused export count ${unusedExports.length} exceeds baseline ${baseline.unusedExports}: ${unusedExports.slice(0, 5).join(", ")}`,
  );
}

// 5. G-brand: no legacy brand tokens in manifests
const brandFiles = [
  path.join(ROOT, "package.json"),
  path.join(ROOT, "apps/desktop/package.json"),
  path.join(ROOT, "apps/desktop/electron-builder.yml"),
];
for (const file of brandFiles) {
  const rel = toPosix(path.relative(ROOT, file));
  const manifest = fs.readFileSync(file, "utf8");
  const txt =
    rel === "apps/desktop/electron-builder.yml"
      ? manifest.replace(
          /^publish:\r?\n {2}provider: github\r?\n {2}owner: ouzx6696-cmyk\r?\n {2}repo: dsh-zhizhang$/m,
          "",
        )
      : manifest;
  if (/writer-agent|local\.writer\.agent|写作 Agent|dsh-zhizhang|@writer\//.test(txt)) {
    errors.push(`[G-brand] Legacy brand reference in ${rel}`);
  }
}

// 6. G-docs: root markdown docs + docs/ directory limited to 6 core docs
const rootDocs = fs
  .readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
  .map((entry) => path.join(ROOT, entry.name));
const docFiles = [...walk(path.join(ROOT, "docs"), [".md"]), ...rootDocs];
if (docFiles.length > 6) {
  errors.push(`[G-docs] Expected <= 6 docs, found ${docFiles.length}`);
}

// 6b. G-links: verify local Markdown links in root + docs/ + SKILL.md files
const skillEntryFiles = [
  ...walk(path.join(ROOT, "packages/fanqie/skills"), [".md"]),
  ...walk(path.join(ROOT, "packages/toutiao/skills"), [".md"]),
].filter((f) => path.basename(f) === "SKILL.md");

for (const mdFile of [
  ...docFiles.filter((f) => path.basename(f) !== "CHANGELOG.md"),
  ...skillEntryFiles,
]) {
  const mdRel = toPosix(path.relative(ROOT, mdFile));
  const stripped = fs.readFileSync(mdFile, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const m of stripped.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
    const rawTarget = m[1].split("#")[0];
    if (!rawTarget || /^(?:https?:|mailto:|file:|data:|#)/i.test(rawTarget)) continue;
    const baseDir = path.dirname(mdFile);
    const direct = path.resolve(baseDir, rawTarget);
    const inRefs = path.resolve(baseDir, "references", rawTarget);
    const inShared = path.resolve(path.dirname(baseDir), "_shared", rawTarget);
    if (!fs.existsSync(direct) && !fs.existsSync(inRefs) && !fs.existsSync(inShared)) {
      errors.push(`[G-links] Broken local link '${m[1]}' in ${mdRel}`);
    }
  }
}

// 6c. G-browser-safe: browser-safe package entrypoints must not transitively import node:*
function resolveRuntimeTsImport(fromRel, spec) {
  if (spec.startsWith("@zhizhang/")) return pkgExportTargetMap.get(spec);
  if (!spec.startsWith(".")) return undefined;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const stem = base.replace(/\.(?:[mc]?js|tsx?)$/, "");
  const candidates = [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`, base];
  return candidates.find((c) => runtimeImportsByRel.has(c));
}

const BROWSER_SAFE_ENTRIES = [
  "packages/fanqie/src/schemas.ts",
  "packages/fanqie/src/studio.ts",
  "packages/workbench/src/editor/index.ts",
];
for (const entryRel of BROWSER_SAFE_ENTRIES) {
  const queue = [entryRel];
  const visited = new Set();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || visited.has(cur)) continue;
    visited.add(cur);
    for (const spec of runtimeImportsByRel.get(cur) ?? []) {
      if (spec.startsWith("node:")) {
        errors.push(`[G-browser-safe] ${entryRel} transitively imports '${spec}' via ${cur}`);
        continue;
      }
      const next = resolveRuntimeTsImport(cur, spec);
      if (next && !visited.has(next)) queue.push(next);
    }
  }
}

// 7. G-rules: pure-TS constants.ts single source PASS_SCORE = 84 & TITLE_MAX = 34
const rulesTs = fs.readFileSync(path.join(ROOT, "packages/toutiao/src/rules/constants.ts"), "utf8");
if (!/PASS_SCORE\s*=\s*84/.test(rulesTs) || !/TITLE_MAX\s*=\s*34/.test(rulesTs)) {
  errors.push(
    "[G-rules] packages/toutiao/src/rules/constants.ts missing PASS_SCORE = 84 or TITLE_MAX = 34",
  );
}

// 7b. G-assets: forbid legacy packages/*/skill directories and .py files under packages/ or desktop resources.
function trackedFiles(dirs) {
  try {
    return execFileSync("git", ["ls-files", "-z", "--", ...dirs], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    return undefined;
  }
}
const assetScanDirs = ["packages", "apps/desktop/resources"];
const trackedAssets = trackedFiles(assetScanDirs);
if (trackedAssets) {
  for (const rel of trackedAssets) {
    const legacy = /^packages\/(fanqie|toutiao)\/skill\//.exec(rel);
    if (legacy)
      errors.push(`[G-assets] Forbidden legacy file under packages/${legacy[1]}/skill: ${rel}`);
    else if (rel.endsWith(".py")) errors.push(`[G-assets] Forbidden Python asset file: ${rel}`);
  }
} else {
  for (const mode of ["fanqie", "toutiao"]) {
    if (fs.existsSync(path.join(ROOT, "packages", mode, "skill"))) {
      errors.push(`[G-assets] Forbidden legacy directory packages/${mode}/skill`);
    }
  }
  for (const pyFile of assetScanDirs.flatMap((dir) => walk(path.join(ROOT, dir), [".py"]))) {
    errors.push(`[G-assets] Forbidden Python asset file: ${toPosix(path.relative(ROOT, pyFile))}`);
  }
}

// 8. G-css: forbid --ui-/--wb-, !important, hex/type/radius/motion literals & non-standard breakpoints
const ALLOWED_MEDIA_PX = new Set([959, 960, 1199, 1200, 1439, 1440, 1680]);
const allCss = [
  ...walk(path.join(ROOT, "packages"), [".css"]),
  ...walk(path.join(ROOT, "apps/desktop/src"), [".css"]),
];
for (const file of allCss) {
  const raw = fs.readFileSync(file, "utf8");
  const txt = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  const rel = toPosix(path.relative(ROOT, file));
  if (/--(?:ui|wb)-/.test(txt)) {
    errors.push(`[G-css] Forbidden --ui-/--wb- variable in ${rel}`);
  }
  if (/!\s*important/i.test(txt)) {
    errors.push(`[G-css] Forbidden !important in ${rel}`);
  }
  const isTokenFile = rel.endsWith("tokens.css") || rel.includes("/tokens/");
  const withoutUrls = txt.replace(/url\([^)]*\)/gi, "");
  if (!isTokenFile && /#[0-9a-fA-F]{3,8}\b/.test(withoutUrls)) {
    errors.push(`[G-css] Raw hex color outside token file in ${rel}`);
  }
  if (!isTokenFile) {
    if (/(?:font-size:\s*[0-9.]+px\b|font:\s*[^;]*\b[0-9.]+px\s*\/)/.test(txt)) {
      errors.push(`[G-css-type] Raw px font-size outside token file in ${rel}`);
    }
    for (const m of txt.matchAll(/border-radius:\s*([^;]+);/g)) {
      const val = m[1].trim();
      if (
        !/^(?:0|50%|inherit|var\(--zz-[\w-]+\))(?:\s+(?:0|50%|inherit|var\(--zz-[\w-]+\)))*$/.test(
          val,
        )
      ) {
        errors.push(`[G-css-radius] Raw border-radius '${val}' outside token file in ${rel}`);
      }
    }
    if (/:\s*[^;{}]*\b\d+(?:\.\d+)?m?s\b/.test(txt)) {
      errors.push(`[G-css-motion] Raw duration literal outside token file in ${rel}`);
    }
    for (const m of txt.matchAll(/@media[^{]*\((?:min|max)-width:\s*(\d+)px\)/g)) {
      const px = Number(m[1]);
      if (!ALLOWED_MEDIA_PX.has(px)) {
        errors.push(`[G-css-bp] Non-standard @media width ${px}px in ${rel}`);
      }
    }
  }
  if (rel === "apps/desktop/src/renderer/styles/index.css" && /\boverrides\b/.test(txt)) {
    errors.push(`[G-css-layer] Forbidden overrides layer in ${rel}`);
  }
  const lines = raw.split(/\r?\n/).length;
  if (lines > 400) {
    warnings.push(`[G-size] ${rel} has ${lines} lines (> 400)`);
  }
}

console.log(
  `[G-type] any=${anyCount}, !=${nonNullCount}, !=:${defAssignCount}, as=${asCount} | [G-error] main=${mainRawErrorCount} | [G-exports] unused=${unusedExports.length}`,
);

if (warnings.length > 0) {
  console.warn("Guard hints:\n" + warnings.map((w) => "  - " + w).join("\n"));
}

if (errors.length > 0) {
  console.error("Guard failed:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
console.log(
  `Guard passed (${allTs.length} TS/TSX files, ${allCss.length} CSS files, ${docFiles.length} docs checked).`,
);
