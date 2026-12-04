import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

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

function countRealAsAssertions(file, src) {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, kind);
  let count = 0;
  function visit(node) {
    if (ts.isAsExpression(node)) {
      const isConst =
        ts.isTypeReferenceNode(node.type) &&
        ts.isIdentifier(node.type.typeName) &&
        node.type.typeName.text === "const";
      if (!isConst) count += 1;
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return count;
}

function stripCommentsOnly(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function collectModuleSpecifiers(file, src) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const specifiers = [];
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return specifiers;
}

// 1. G-core: packages/core only imports node: and contains zero mode business terms
const coreFiles = walk(path.join(ROOT, "packages/core/src"), [".ts"]);
for (const file of coreFiles) {
  const txt = fs.readFileSync(file, "utf8");
  const rel = toPosix(path.relative(ROOT, file));
  for (const spec of collectModuleSpecifiers(file, txt)) {
    if (!spec.startsWith("node:") && !spec.startsWith(".")) {
      errors.push(`[G-core] Forbidden non-node import '${spec}' in ${rel}`);
    }
  }
  if (/\b(fanqie|toutiao)\b/.test(txt)) {
    errors.push(`[G-core] Business term found in ${rel}`);
  }
}

// 2. G-layer & G-facade & G-app & G-pi & G-type & G-size & G-copy
const allTs = [
  ...walk(path.join(ROOT, "packages"), [".ts", ".tsx"]),
  ...walk(path.join(ROOT, "apps/desktop/src"), [".ts", ".tsx"]),
];

let anyCount = 0;
let nonNullCount = 0;
let defAssignCount = 0;
let asCount = 0;

for (const file of allTs) {
  const txt = fs.readFileSync(file, "utf8");
  const rel = toPosix(path.relative(ROOT, file));
  const noComments = stripCommentsOnly(txt);
  const codeOnly = noComments.replace(/(["'`])(?:\\.|(?!\1)[^\\\r\n])*\1/g, '""');

  if (/packages\/[^/]+\/src\//.test(noComments)) {
    errors.push(`[G-facade] Deep src import in ${rel}`);
  }
  if (rel.startsWith("packages/fanqie/") && /@zhizhang\/toutiao/.test(noComments)) {
    errors.push(`[G-layer] fanqie imports toutiao in ${rel}`);
  }
  if (rel.startsWith("packages/toutiao/") && /@zhizhang\/fanqie/.test(noComments)) {
    errors.push(`[G-layer] toutiao imports fanqie in ${rel}`);
  }
  if (
    rel.startsWith("packages/ui/") &&
    /@zhizhang\/(?:fanqie|toutiao|workbench|desktop)/.test(noComments)
  ) {
    errors.push(`[G-layer] ui must not depend on mode or app packages in ${rel}`);
  }

  // G-app: session/renderer must not import main/
  if (rel.startsWith("apps/desktop/src/session/") || rel.startsWith("apps/desktop/src/renderer/")) {
    if (/(?:from|import\s*\()\s*["'][^"']*(?:^|\/)main(?:\/|["'])/.test(noComments)) {
      errors.push(`[G-app] session/renderer imports main/ in ${rel}`);
    }
  }

  // G-pi: @earendil-works/pi-* only allowed in apps/desktop/src/session/pi-{adapter,messages}.ts
  if (
    /(?:from|import\s*\()\s*["']@earendil-works\/pi-/.test(noComments) &&
    rel !== "apps/desktop/src/session/pi-adapter.ts" &&
    rel !== "apps/desktop/src/session/pi-messages.ts"
  ) {
    errors.push(
      `[G-pi] @earendil-works/pi-* only allowed in session/pi-{adapter,messages}.ts (found in ${rel})`,
    );
  }

  // G-runtime: runtime TS code must remain 100% pure TypeScript with zero Python dependency
  if (
    /(?:from|import\s*\()\s*["']@zhizhang\/core\/python["']|\bwriter_bridge\.py\b/.test(noComments)
  ) {
    errors.push(`[G-runtime] Runtime Python dependency found in ${rel}`);
  }

  // G-copy: forbid Chinese text in JSX across all .tsx files (renderer, ui, and workbench/client)
  if (file.endsWith(".tsx")) {
    const jsxChinese = noComments.match(/>[^<>{}]*[\u4e00-\u9fff][^<>{}]*</g) || [];
    if (jsxChinese.length > 0) {
      errors.push(`[G-copy] Chinese literal in JSX in ${rel} (${jsxChinese.length} occurrence(s))`);
    }
  }

  // G-copy: forbid duplicating PASS_SCORE = 84, TITLE_MAX = 34, or toutiao status constants in TS
  if (
    rel !== "packages/toutiao/src/rules/constants.ts" &&
    /(?:PASS_SCORE|passScore|TITLE_MAX|titleMax)\s*=\s*(?:84|34)\b/.test(noComments)
  ) {
    errors.push(
      `[G-copy] Hardcoded business constant (84/34) in ${rel}; read from packages/toutiao/src/rules/constants.ts`,
    );
  }
  if (
    rel !== "packages/toutiao/src/domain/status.ts" &&
    /(?:ARTICLE_STATUSES|FIXED_DELIVERY_ENDING)\s*=/.test(noComments)
  ) {
    errors.push(`[G-copy] Duplicate status/ending definition in ${rel}`);
  }

  // G-type: count any, !, !:, and real non-const `as` type assertions via TS AST
  anyCount += (codeOnly.match(/:\s*any\b|<any>|as\s+any\b|\bany\[\]/g) || []).length;
  defAssignCount += (codeOnly.match(/\w+!\s*:/g) || []).length;
  nonNullCount += (codeOnly.match(/[\w)\]]!\s*(?:[.;,)\]]|\?\.)/g) || []).length;
  asCount += countRealAsAssertions(file, txt);

  // G-size: >400 lines hint
  const lines = txt.split(/\r?\n/).length;
  if (lines > 400) {
    warnings.push(`[G-size] ${rel} has ${lines} lines (> 400)`);
  }
}

const baselinePath = path.join(ROOT, "scripts/any-baseline.json");
const baseline = fs.existsSync(baselinePath)
  ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
  : {};

if (typeof baseline.any === "number" && anyCount > baseline.any) {
  errors.push(`[G-type] any count ${anyCount} exceeds baseline ${baseline.any}`);
}
if (typeof baseline.nonNull === "number" && nonNullCount > baseline.nonNull) {
  errors.push(`[G-type] non-null (!) count ${nonNullCount} exceeds baseline ${baseline.nonNull}`);
}
if (defAssignCount > 0) {
  errors.push(`[G-type] definite assignment (!:) count ${defAssignCount} must be 0`);
}
if (typeof baseline.as === "number" && asCount > baseline.as) {
  errors.push(`[G-type] 'as' assertion count ${asCount} exceeds baseline ${baseline.as}`);
}

// 3. G-error: no throw new Error( in packages/*/src/ and baseline-capped in apps/desktop/src/main/
for (const file of walk(path.join(ROOT, "packages"), [".ts", ".tsx"])) {
  const txt = fs.readFileSync(file, "utf8");
  const rel = toPosix(path.relative(ROOT, file));
  if (/throw\s+new\s+Error\(/.test(txt)) {
    errors.push(`[G-error] Raw throw new Error() in ${rel}`);
  }
}

let mainRawErrorCount = 0;
for (const file of [
  ...walk(path.join(ROOT, "apps/desktop/src/main"), [".ts", ".tsx"]),
  ...walk(path.join(ROOT, "apps/desktop/src/server"), [".ts", ".tsx"]),
  ...walk(path.join(ROOT, "apps/desktop/src/session"), [".ts", ".tsx"]),
  path.join(ROOT, "apps/desktop/src/network.ts"),
  path.join(ROOT, "apps/desktop/src/exports.ts"),
]) {
  if (!fs.existsSync(file)) continue;
  const txt = fs.readFileSync(file, "utf8");
  const rel = toPosix(path.relative(ROOT, file));
  const matches = txt.match(/throw\s+new\s+Error\(/g) || [];
  if (matches.length > 0) {
    mainRawErrorCount += matches.length;
    warnings.push(`[G-error] Raw throw new Error() in ${rel} (${matches.length})`);
  }
}
if (typeof baseline.mainRawError === "number" && mainRawErrorCount > baseline.mainRawError) {
  errors.push(
    `[G-error] main/server/session raw throw new Error() count ${mainRawErrorCount} exceeds baseline ${baseline.mainRawError}`,
  );
}

// 3b. G-pack: desktop installer must not bundle out/**/*, out/web, or out/server
const builderCfgPath = path.join(ROOT, "apps/desktop/electron-builder.yml");
if (fs.existsSync(builderCfgPath)) {
  const builderCfg = fs.readFileSync(builderCfgPath, "utf8");
  if (/^\s*-\s*["']?out\/(?:\*\*\/\*|web|server)/m.test(builderCfg)) {
    errors.push(
      "[G-pack] apps/desktop/electron-builder.yml must not bundle out/**/*, out/web, or out/server",
    );
  }
}

// 4. G-exports: verify package.json exports targets & track unreferenced non-barrel exports
for (const pkgDir of fs.readdirSync(path.join(ROOT, "packages"), { withFileTypes: true })) {
  if (!pkgDir.isDirectory()) continue;
  const pkgJsonPath = path.join(ROOT, "packages", pkgDir.name, "package.json");
  if (!fs.existsSync(pkgJsonPath)) continue;
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  if (pkgJson.exports && typeof pkgJson.exports === "object") {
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
      if (
        !fs.existsSync(path.join(fullBase, srcCandidate)) &&
        !fs.existsSync(path.join(fullBase, tsxCandidate)) &&
        !fs.existsSync(path.join(fullBase, targetStr))
      ) {
        errors.push(
          `[G-exports] Missing export source for ${pkgJson.name} (${subpath}): ${targetStr}`,
        );
      }
    }
  }
}

const testFiles = walk(path.join(ROOT, "test"), [".mjs", ".ts"]);
const combinedCorpus = [...allTs, ...testFiles].map((f) => fs.readFileSync(f, "utf8")).join("\n");
const reexportedFiles = new Set();
for (const file of allTs) {
  const txt = fs.readFileSync(file, "utf8");
  for (const m of txt.matchAll(/export\s+\*\s+from\s+["']([^"']+)["']/g)) {
    const base = path.normalize(path.join(path.dirname(file), m[1].replace(/\.js$/, "")));
    reexportedFiles.add(`${base}.ts`);
    reexportedFiles.add(`${base}.tsx`);
    reexportedFiles.add(path.join(base, "index.ts"));
    reexportedFiles.add(path.join(base, "index.tsx"));
  }
}
const unusedExports = [];
for (const file of allTs) {
  const norm = path.normalize(file);
  if (file.endsWith("index.ts") || file.endsWith("index.tsx") || file.endsWith(".d.ts")) continue;
  if (reexportedFiles.has(norm)) continue;
  const txt = fs.readFileSync(file, "utf8");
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
  // The release repository slug is an update endpoint, separate from the product brand.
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

// 7. G-rules: pure-TS constants.ts single source PASS_SCORE = 84 & TITLE_MAX = 34
const rulesTs = fs.readFileSync(path.join(ROOT, "packages/toutiao/src/rules/constants.ts"), "utf8");
if (!/PASS_SCORE\s*=\s*84/.test(rulesTs) || !/TITLE_MAX\s*=\s*34/.test(rulesTs)) {
  errors.push(
    "[G-rules] packages/toutiao/src/rules/constants.ts missing PASS_SCORE = 84 or TITLE_MAX = 34",
  );
}

// 7b. G-assets: forbid legacy packages/*/skill directories and .py files under packages/ or desktop resources.
// 只检查 git 跟踪的文件：旧版本拉取后残留的、已被忽略的 __pycache__ 等不应让本地 check 失败。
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

// 8. G-css: forbid --ui-/--wb- and hex colors in non-token CSS files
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
  const isTokenFile = rel.endsWith("tokens.css") || rel.includes("/tokens/");
  const withoutUrls = txt.replace(/url\([^)]*\)/gi, "");
  if (!isTokenFile && /#[0-9a-fA-F]{3,8}\b/.test(withoutUrls)) {
    errors.push(`[G-css] Raw hex color outside token file in ${rel}`);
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
