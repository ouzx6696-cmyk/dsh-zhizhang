/**
 * 跨层不变量守卫：检测 CSS @layer 优先级倒置、编译产物层序单调性与浏览器构建告警。
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const EXPECTED_LAYERS = ["primitives", "layout", "features"];

export function checkCssLayerSource(rootDir) {
  const findings = [];
  const indexRel = "apps/desktop/src/renderer/styles/index.css";
  const indexAbs = path.join(rootDir, indexRel);
  if (!nonempty(indexAbs)) findings.push(issue("SOURCE_MISSING", indexRel, "缺少样式入口。"));
  else {
    const css = fs.readFileSync(indexAbs, "utf8");
    const orderRe = /@layer\s+primitives\s*,\s*layout\s*,\s*features\s*;/;
    if (!orderRe.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_LAYER_ORDER",
        file: indexRel,
        line: 1,
        message: "入口样式须显式声明 @layer primitives, layout, features;",
      });
    }
    if (/\boverrides\b/.test(css)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_FORBIDDEN_OVERRIDES",
        file: indexRel,
        line: 1,
        message: "禁止回归 overrides 覆盖层；样式应回填进原语或对应层",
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
  }

  const appRel = "apps/desktop/src/renderer/app/App.tsx";
  const appAbs = path.join(rootDir, appRel);
  if (!nonempty(appAbs)) findings.push(issue("SOURCE_MISSING", appRel, "缺少应用入口。"));
  else {
    const tsx = fs.readFileSync(appAbs, "utf8");
    if (/import\s+["']@zhizhang\/ui\/components\.css["']/.test(tsx)) {
      findings.push({
        category: "invariant",
        severity: "error",
        code: "CSS_APP_UNLAYERED_IMPORT",
        file: appRel,
        message:
          "App.tsx 禁止未分层导入 @zhizhang/ui/components.css（必须在 index.css 内以 layer(primitives) 引入）",
      });
    }
  }
  return findings;
}

export function checkCompiledCssBundle(cssText, relFile) {
  const findings = [];
  const head = cssText.slice(0, 400);
  const declRe = /@layer\s+primitives\s*,\s*layout\s*,\s*features\s*;/;
  if (!declRe.test(head)) {
    findings.push({
      category: "invariant",
      severity: "error",
      code: "CSS_BUNDLE_LAYER_HEADER",
      file: relFile,
      message: "编译后的 CSS 顶部缺少 @layer primitives,layout,features; 声明",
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

const OUT = "apps/desktop/out";
const STAGE = "apps/desktop/resources/zhizhang";

function issue(code, file, message) {
  return { category: "invariant", severity: "error", code, file, message };
}

function nonempty(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0;
}

export function checkBuiltArtifacts(rootDir, targets = ["web", "desktop"]) {
  const findings = [];
  const abs = (file) => path.join(rootDir, file);
  const need = (rel) => {
    if (nonempty(abs(rel))) return true;
    findings.push(issue("ARTIFACT_MISSING", rel, "缺失或为空。请先构建对应目标。"));
    return false;
  };
  const digest = (rel) =>
    createHash("sha256")
      .update(fs.readFileSync(abs(rel)))
      .digest("hex");
  const checkDigest = (rel, sha) => {
    if (need(rel) && digest(rel) !== sha)
      findings.push(issue("ARTIFACT_STALE", rel, "构建副本与源清单不符，请重新构建。"));
  };

  for (const target of targets) {
    if (target !== "web" && target !== "desktop") {
      findings.push(
        issue("UNKNOWN_TARGET", target, "--target 只能为 all、source、web 或 desktop。"),
      );
      continue;
    }
    const base = OUT + (target === "web" ? "/web" : "/renderer");
    const entry = base + "/index.html";
    const found = new Set();
    if (need(entry)) {
      // 校验 HTML 实际引用，不能用过期的另一份 index-* 代替丢失的入口。
      const html = fs.readFileSync(abs(entry), "utf8").replace(/<!--[\s\S]*?-->/g, "");
      for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
        const js = /^<script\b/i.test(tag);
        if (!js && !/\brel=["']stylesheet["']/i.test(tag)) continue;
        const ref = (js ? /\ssrc=["']([^"']+)["']/i : /\shref=["']([^"']+)["']/i).exec(tag)?.[1];
        if (!ref || !/^(?:\.?\/)?assets\/[\w.-]+\.(?:js|css)$/.test(ref)) continue;
        const ext = js ? "js" : "css";
        if (!ref.endsWith("." + ext)) continue;
        const rel = base + "/" + ref.replace(/^\.?\//, "");
        if (!need(rel)) continue;
        if (js) {
          found.add(ext);
        } else {
          const css = fs.readFileSync(abs(rel), "utf8");
          // 只排除单独抽取的字体表；主题入口名无需固定为 index-*。
          if (/^\s*@font-face/.test(css) && !css.includes("@layer")) continue;
          found.add(ext);
          findings.push(...checkCompiledCssBundle(css, rel));
        }
      }
    }
    for (const ext of ["css", "js"]) {
      if (!found.has(ext))
        findings.push(issue("ENTRY_MISSING", entry, `没有命中可用的 ${ext} 入口。`));
    }
    if (!found.has("css") && fs.existsSync(abs(base + "/assets"))) {
      // 即使入口损坏，仍报告残留 CSS 中可定位的问题；不将其判定为有效入口。
      for (const name of fs.readdirSync(abs(base + "/assets"))) {
        const rel = base + "/assets/" + name;
        if (/^index-.*\.css$/.test(name) && nonempty(abs(rel)))
          findings.push(...checkCompiledCssBundle(fs.readFileSync(abs(rel), "utf8"), rel));
      }
    }
    need(OUT + "/worker/docx-worker.js");
    if (target === "web") {
      need(OUT + "/server/web-server.mjs");
      need("packages/fanqie/dist/mcp/zhizhang-mcp.mjs");
      continue;
    }
    need(OUT + "/main/main.js");
    need(OUT + "/preload/preload.cjs");
    need(STAGE + "/licenses/noto-serif-sc-LICENSE");
    need(STAGE + "/licenses/MITNC-1.0-LICENSE");
    for (const [source, staged] of [
      ["scripts/backup.mjs", "scripts/zhizhang-backup.mjs"],
      ["assets/manifest.json", "assets/manifest.json"],
      ["assets/sources.json", "assets/sources.json"],
    ]) {
      if (need(source)) checkDigest(STAGE + "/" + staged, digest(source));
    }
    const manifest = "assets/manifest.json";
    if (nonempty(abs(manifest))) {
      try {
        const { entries } = JSON.parse(fs.readFileSync(abs(manifest), "utf8"));
        if (!Array.isArray(entries) || !entries.length) throw new Error("未命中技能文件");
        for (const row of entries) {
          const m = /^packages\/(fanqie|toutiao)\/skills\/(.+)$/.exec(row.path);
          if (!m || m[2].split(/[\\/]/).includes("..")) throw new Error("技能路径格式错误");
          checkDigest(`${STAGE}/skills/${m[1]}/${m[2]}`, row.sha256);
        }
      } catch (error) {
        findings.push(issue("ARTIFACT_MANIFEST", manifest, error.message));
      }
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

export function runInvariants(rootDir, targets) {
  return [...checkCssLayerSource(rootDir), ...checkBuiltArtifacts(rootDir, targets)];
}
