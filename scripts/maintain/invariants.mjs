/**
 * 跨层不变量守卫：检测 CSS @layer 优先级倒置、编译产物层序单调性与浏览器构建告警。
 */
import fs from "node:fs";
import path from "node:path";

const EXPECTED_LAYERS = ["primitives", "workbench", "layout", "features"];

export function checkCssLayerSource(rootDir) {
  const findings = [];
  const indexRel = "apps/desktop/src/renderer/styles/index.css";
  const indexAbs = path.join(rootDir, indexRel);
  if (fs.existsSync(indexAbs)) {
    const css = fs.readFileSync(indexAbs, "utf8");
    const orderRe = /@layer\s+primitives\s*,\s*workbench\s*,\s*layout\s*,\s*features\s*;/;
    if (!orderRe.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_LAYER_ORDER",
        file: indexRel,
        line: 1,
        message: "入口样式须显式声明 @layer primitives, workbench, layout, features;",
      });
    }
    if (/\boverrides\b/.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_FORBIDDEN_OVERRIDES",
        file: indexRel,
        line: 1,
        message: "纸感极简 4.0 禁止回归 overrides 覆盖层；样式应回填进原语或对应层",
      });
    }
    if (!/@import\s+["']@zhizhang\/ui\/components\.css["']\s+layer\(primitives\)\s*;/.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_UI_UNLAYERED",
        file: indexRel,
        message: "@zhizhang/ui/components.css 必须在 index.css 中以 layer(primitives) 引入",
      });
    }
    if (!/@import\s+["']@zhizhang\/workbench\/styles\.css["']\s+layer\(workbench\)\s*;/.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_WB_UNLAYERED",
        file: indexRel,
        message: "@zhizhang/workbench/styles.css 必须在 index.css 中以 layer(workbench) 引入",
      });
    }
  }

  const appRel = "apps/desktop/src/renderer/app/App.tsx";
  const appAbs = path.join(rootDir, appRel);
  if (fs.existsSync(appAbs)) {
    const tsx = fs.readFileSync(appAbs, "utf8");
    if (/import\s+["']@zhizhang\/(?:ui\/components|workbench\/styles)\.css["']/.test(tsx)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_APP_UNLAYERED_IMPORT",
        file: appRel,
        message: "App.tsx 禁止未分层导入 components.css / styles.css（会反压 overrides 层）",
      });
    }
  }
  return findings;
}

export function checkCompiledCssBundle(cssText, relFile) {
  const findings = [];
  const head = cssText.slice(0, 400);
  const declRe = /@layer\s+primitives\s*,\s*workbench\s*,\s*layout\s*,\s*features\s*;/;
  if (!declRe.test(head)) {
    findings.push({
      category: "invariant",
      severity: "error",
      code: "CSS_BUNDLE_LAYER_HEADER",
      file: relFile,
      message: "编译后的 CSS 顶部缺少 @layer primitives,workbench,layout,features; 声明",
    });
    return findings;
  }

  const spans = [];
  for (const name of EXPECTED_LAYERS) {
    const re = new RegExp(`@layer\\s+${name}\\s*\\{`, "g");
    let first = -1;
    let last = -1;
    let match;
    while ((match = re.exec(cssText)) !== null) {
      if (first === -1) first = match.index;
      last = match.index;
    }
    if (first === -1) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_BUNDLE_MISSING_LAYER",
        file: relFile,
        message: `编译后的 CSS 缺失 @layer ${name}`,
      });
    } else {
      spans.push({ name, first, last });
    }
  }

  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i - 1].last > spans[i].first) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_BUNDLE_ORDER_INVERSION",
        file: relFile,
        message: `编译 CSS 层序交错：${spans[i - 1].name} 晚于 ${spans[i].name} 出现`,
      });
    }
  }
  return findings;
}

export function checkBuiltArtifacts(rootDir) {
  const findings = [];
  for (const assetsRel of ["apps/desktop/out/web/assets", "apps/desktop/out/renderer/assets"]) {
    const absDir = path.join(rootDir, assetsRel);
    if (!fs.existsSync(absDir)) continue;
    for (const name of fs.readdirSync(absDir)) {
      if (!/^index-.*\.css$/.test(name)) continue;
      const relFile = `${assetsRel}/${name}`;
      const text = fs.readFileSync(path.join(absDir, name), "utf8");
      findings.push(...checkCompiledCssBundle(text, relFile));
    }
  }
  return findings;
}

export function checkBuildWarnings(output, label) {
  const findings = [];
  for (const line of output.split(/\r?\n/)) {
    if (/configLoader:\s*'native'|without a file extension/i.test(line)) {
      findings.push({
        category: "build",
        severity: "error",
        code: "BUILD_CONFIG_EXT",
        message: `[${label}] ${line.trim()}`,
      });
    } else if (/has been externalized for browser compatibility/i.test(line)) {
      findings.push({
        category: "build",
        severity: "error",
        code: "BUILD_NODE_EXTERNALIZED",
        message: `[${label}] ${line.trim()}`,
      });
    }
  }
  return findings;
}

export function runInvariants(rootDir) {
  return [...checkCssLayerSource(rootDir), ...checkBuiltArtifacts(rootDir)];
}
