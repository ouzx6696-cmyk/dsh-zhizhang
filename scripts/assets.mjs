#!/usr/bin/env node
// 织章内置方法资产的清单生成与完整性校验脚本（纯 profiles 单源模式）：
//   node scripts/assets.mjs manifest     重新生成 assets/manifest.json
//   node scripts/assets.mjs check        校验清单 SHA-256 与 stage-map.json 文件/二级标题切片
// 通用参数：--root <目录>  在指定仓库副本上执行
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const ROOT = path.resolve(flag("--root") ?? SCRIPT_ROOT);
const [cmd] = argv;

const SKIP = new Set(["__pycache__", ".git", ".DS_Store", "node_modules", "Thumbs.db"]);
const posix = (p) => p.split(path.sep).join("/");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

async function walk(dir, base = dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, base, out);
    else if (e.isFile()) out.push(posix(path.relative(base, p)));
  }
  return out.sort();
}

const loadSources = async () =>
  JSON.parse(await readFile(path.join(ROOT, "assets/sources.json"), "utf8"));

function kindOfProfileFile(rel) {
  if (rel === "profile.json" || rel === "stage-map.json") return "meta";
  if (rel.startsWith("corpus-")) return "corpus";
  if (/^templates?-/.test(rel)) return "template";
  if (/^examples-/.test(rel)) return "example";
  return "method";
}

async function buildManifest() {
  const sources = await loadSources();
  const entries = [];
  const summary = {};
  for (const src of sources.sources) {
    const sum = (summary[src.id] = {
      title: src.title,
      mode: src.mode,
      kind: src.kind,
      files: 0,
      bytes: 0,
      loadable: 0,
      byKind: {},
    });
    const dest = path.join(ROOT, src.dest);
    for (const rel of await walk(dest)) {
      const buf = await readFile(path.join(dest, rel));
      const id = rel.endsWith(".md") ? rel.replace(/\.md$/, "") : undefined;
      const kind = kindOfProfileFile(rel);
      entries.push({
        source: src.id,
        ...(id ? { id, ...(src.tool ? { tool: src.tool } : {}) } : {}),
        kind,
        origin: "local",
        path: `${src.dest}/${rel}`,
        bytes: buf.length,
        sha256: sha(buf),
      });
      sum.files++;
      sum.bytes += buf.length;
      if (id) sum.loadable++;
      sum.byKind[kind] = (sum.byKind[kind] ?? 0) + 1;
    }
  }
  return {
    schemaVersion: 3,
    note: "由 scripts/assets.mjs manifest 自动生成，勿手改",
    sources: summary,
    entries,
  };
}

async function writeManifest() {
  const m = await buildManifest();
  await writeFile(path.join(ROOT, "assets/manifest.json"), JSON.stringify(m, null, 2) + "\n");
  return m;
}

async function check() {
  const problems = [];
  const sources = await loadSources();
  const file = path.join(ROOT, "assets/manifest.json");
  if (!existsSync(file)) return ["缺少 assets/manifest.json：运行 npm run assets -- manifest"];
  const saved = JSON.parse(await readFile(file, "utf8"));
  const now = await buildManifest();
  const key = (e) => `${e.source}|${e.path}|${e.id ?? ""}`;
  const a = new Map(saved.entries.map((e) => [key(e), e]));
  const b = new Map(now.entries.map((e) => [key(e), e]));

  for (const [k, e] of b) {
    const old = a.get(k);
    if (!old) problems.push(`清单里没有：${e.path}${e.id ? `（${e.id}）` : ""}`);
    else if (old.sha256 !== e.sha256) {
      problems.push(`内容变了：${e.path}（运行 npm run assets -- manifest 重建清单）`);
    } else if (old.kind !== e.kind) {
      problems.push(`分类变了：${e.path}`);
    }
  }
  for (const [k, e] of a) {
    if (!b.has(k)) problems.push(`磁盘上已没有：${e.path}${e.id ? `（${e.id}）` : ""}`);
  }

  for (const src of sources.sources) {
    const dest = path.join(ROOT, src.dest);
    const metaPath = path.join(dest, "profile.json");
    let parentDir;
    if (existsSync(metaPath)) {
      const meta = JSON.parse(await readFile(metaPath, "utf8"));
      if (typeof meta?.extends === "string" && meta.extends.trim()) {
        parentDir = path.join(path.dirname(dest), meta.extends.trim());
      }
    }
    const stageMapPath = path.join(dest, "stage-map.json");
    if (!existsSync(stageMapPath)) {
      problems.push(`${src.id} 缺少 stage-map.json`);
      continue;
    }
    const stageMap = JSON.parse(await readFile(stageMapPath, "utf8"));
    const stages = stageMap.stages ?? stageMap;
    for (const [stage, spec] of Object.entries(stages)) {
      const refs = Array.isArray(spec)
        ? spec
        : [
            ...(Array.isArray(spec?.take) ? spec.take : []),
            ...(Array.isArray(spec?.append) ? spec.append : []),
          ];
      for (const entry of refs) {
        const rel = typeof entry === "string" ? entry : entry?.file;
        if (typeof rel !== "string") continue;
        const fileName = rel.endsWith(".md") ? rel : `${rel}.md`;
        const localPath = path.join(dest, fileName);
        const parentPath = parentDir ? path.join(parentDir, fileName) : undefined;
        const targetPath = existsSync(localPath)
          ? localPath
          : parentPath && existsSync(parentPath)
            ? parentPath
            : undefined;
        if (!targetPath) {
          problems.push(`${src.id} stage-map.json 阶段 ${stage} 引用的 ${fileName} 不存在`);
          continue;
        }
        if (Array.isArray(entry?.sections) && entry.sections.length > 0) {
          const md = await readFile(targetPath, "utf8");
          const headings = new Set(
            md
              .split(/\r?\n/)
              .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1]?.trim())
              .filter(Boolean),
          );
          for (const sec of entry.sections) {
            if (!headings.has(sec)) {
              problems.push(
                `${src.id} stage-map.json 阶段 ${stage} 引用的 ${fileName}#${sec} 标题不存在`,
              );
            }
          }
        }
      }
    }
  }
  return problems;
}

try {
  if (cmd === "manifest") {
    const m = await writeManifest();
    for (const [id, s] of Object.entries(m.sources)) {
      console.log(`${id}：${s.files} 份，可加载 ${s.loadable}，${Math.round(s.bytes / 1024)}KB`);
    }
  } else if (cmd === "check") {
    const p = await check();
    if (p.length) {
      console.error(`资产检查未通过（${p.length} 项）：\n` + p.map((x) => "  - " + x).join("\n"));
      process.exit(1);
    }
    console.log("资产检查通过：清单与方案阶段映射与磁盘一致");
  } else {
    console.log("用法：node scripts/assets.mjs manifest | check [--root 目录]");
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
