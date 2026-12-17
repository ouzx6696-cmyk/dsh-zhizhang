#!/usr/bin/env node
// 织章内置技能包清单生成与完整性校验脚本（标准 SKILL.md 单源模式）：
//   node scripts/assets.mjs manifest     重新生成 assets/manifest.json
//   node scripts/assets.mjs check        校验清单 SHA-256、SKILL.md frontmatter 与 references 完整性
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

function kindOfSkillFile(rel) {
  if (rel.endsWith("/SKILL.md") || rel === "SKILL.md") return "skill";
  if (rel.startsWith("styles/")) return "style";
  if (rel.startsWith("_shared/")) return "shared-reference";
  if (rel.includes("/references/corpus-")) return "corpus";
  if (rel.includes("/references/examples-")) return "example";
  if (rel.includes("/references/template")) return "template";
  return "reference";
}

function parseFrontmatterBlock(raw) {
  const normalized = raw.replace(/^\uFEFF/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!m) return null;
  const fields = {};
  let listKey;
  for (const line of m[1].split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    if (listKey && /^\s*-\s+(.+)$/.test(line)) {
      const item = /^\s*-\s+(.+)$/.exec(line)[1].trim();
      fields[listKey].push(item.replace(/^["']|["']$/g, ""));
      continue;
    }
    listKey = undefined;
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(t);
    if (!kv) continue;
    const [, k, rest] = kv;
    if (!rest.trim()) {
      fields[k] = [];
      listKey = k;
    } else {
      fields[k] = rest.trim().replace(/^["']|["']$/g, "");
    }
  }
  return { fields, body: m[2].trim() };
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
      skills: 0,
      styles: 0,
      byKind: {},
    });
    const dest = path.join(ROOT, src.dest);
    for (const rel of await walk(dest)) {
      const buf = await readFile(path.join(dest, rel));
      const kind = kindOfSkillFile(rel);
      const id = rel.endsWith(".md") ? rel.replace(/\.md$/, "") : undefined;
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
      if (kind === "skill") sum.skills++;
      if (kind === "style") sum.styles++;
      sum.byKind[kind] = (sum.byKind[kind] ?? 0) + 1;
    }
  }
  return {
    schemaVersion: 4,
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
    if (!old) problems.push(`清单里没有：${e.path}`);
    else if (old.sha256 !== e.sha256) {
      problems.push(`内容变了：${e.path}（运行 npm run assets -- manifest 重建清单）`);
    } else if (old.kind !== e.kind) {
      problems.push(`分类变了：${e.path}`);
    }
  }
  for (const [k, e] of a) {
    if (!b.has(k)) problems.push(`磁盘上已没有：${e.path}`);
  }

  // [G-assets-dedupe] 禁止内置技能包内存在 SHA-256 完全相同的重复文件
  const seenHashes = new Map();
  for (const e of now.entries) {
    const prev = seenHashes.get(e.sha256);
    if (prev) {
      problems.push(`[G-assets-dedupe] 存在重复内容资产：${e.path} 与 ${prev}`);
    } else {
      seenHashes.set(e.sha256, e.path);
    }
  }

  for (const src of sources.sources) {
    const dest = path.join(ROOT, src.dest);
    const dirs = await readdir(dest, { withFileTypes: true });
    const referencedFiles = new Set();
    for (const d of dirs) {
      if (!d.isDirectory() || d.name.startsWith(".") || d.name === "_shared") continue;
      if (d.name === "styles") {
        const styleFiles = (await readdir(path.join(dest, "styles"))).filter((f) =>
          f.endsWith(".md"),
        );
        for (const sf of styleFiles) {
          const full = path.join(dest, "styles", sf);
          const parsed = parseFrontmatterBlock(await readFile(full, "utf8"));
          if (!parsed || !parsed.fields.name || !parsed.body) {
            problems.push(`${src.id} 风格包格式不完整：styles/${sf}`);
          }
        }
        continue;
      }
      const skillFile = path.join(dest, d.name, "SKILL.md");
      if (!existsSync(skillFile)) {
        problems.push(`${src.id} 目录缺少 SKILL.md：${d.name}`);
        continue;
      }
      const parsed = parseFrontmatterBlock(await readFile(skillFile, "utf8"));
      if (!parsed) {
        problems.push(`${src.id} SKILL.md 缺少 YAML frontmatter：${d.name}/SKILL.md`);
        continue;
      }
      if (!parsed.fields.name || !parsed.fields.description || !parsed.body) {
        problems.push(`${src.id} SKILL.md 缺少 name/description/正文：${d.name}/SKILL.md`);
      }
      if (parsed.fields.mode && parsed.fields.mode !== "any" && parsed.fields.mode !== src.mode) {
        problems.push(`${src.id} SKILL.md mode 不匹配：${d.name}/SKILL.md`);
      }
      const refs = Array.isArray(parsed.fields.references) ? parsed.fields.references : [];
      for (const ref of refs) {
        const refRel = `${d.name}/references/${ref}`;
        const sharedRel = `_shared/${ref}`;
        if (existsSync(path.join(dest, refRel))) {
          referencedFiles.add(refRel);
        } else if (existsSync(path.join(dest, sharedRel))) {
          referencedFiles.add(sharedRel);
        } else {
          problems.push(`${src.id} ${d.name}/SKILL.md 引用的参考文件不存在：references/${ref}`);
          continue;
        }
        const isVerticalCorpus =
          ref.startsWith("corpus-") &&
          ref !== "corpus-common.md" &&
          ref !== "corpus-benchmark.md" &&
          !ref.startsWith("corpus-story-");
        const hasTrigger =
          parsed.body.includes(ref) ||
          (isVerticalCorpus && parsed.body.includes("corpus-<垂类>.md"));
        if (!hasTrigger) {
          problems.push(
            `[G-assets-trigger] ${src.id} ${d.name}/SKILL.md 正文未写明参考 ${ref} 的按需加载触发时机`,
          );
        }
      }
    }
    for (const rel of await walk(dest)) {
      if (!rel.endsWith(".md")) continue;
      if (rel.startsWith("_shared/") || rel.includes("/references/")) {
        if (!referencedFiles.has(rel)) {
          problems.push(`[G-assets-orphan] ${src.id} 未被任何 SKILL.md 引用的参考文件：${rel}`);
        }
      }
    }
  }

  // [G-assets-thresholds] 校验头条 SKILL.md 关键硬阈值与唯一规则源 constants.ts 一致
  const ttConstFile = path.join(ROOT, "packages/toutiao/src/rules/constants.ts");
  if (existsSync(ttConstFile)) {
    const ttConst = await readFile(ttConstFile, "utf8");
    const titleMax = /export const TITLE_MAX = (\d+);/.exec(ttConst)?.[1];
    const passScore = /export const PASS_SCORE = (\d+);/.exec(ttConst)?.[1];
    const ttSkillsRoot = path.join(ROOT, "packages/toutiao/skills");
    if (titleMax && passScore && existsSync(ttSkillsRoot)) {
      for (const rel of await walk(ttSkillsRoot)) {
        if (!rel.endsWith("/SKILL.md")) continue;
        const text = await readFile(path.join(ttSkillsRoot, rel), "utf8");
        for (const m of text.matchAll(/≤\s*(\d+)\s*字/g)) {
          if (m[1] !== titleMax) {
            problems.push(
              `[G-assets-thresholds] packages/toutiao/skills/${rel} 标题上限 ${m[1]} 字与 constants.ts TITLE_MAX=${titleMax} 不一致`,
            );
          }
        }
        for (const m of text.matchAll(/≥\s*(\d+)\s*分/g)) {
          if (m[1] !== passScore) {
            problems.push(
              `[G-assets-thresholds] packages/toutiao/skills/${rel} 质检及格线 ${m[1]} 分与 constants.ts PASS_SCORE=${passScore} 不一致`,
            );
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
      console.log(
        `${id}：${s.files} 份（${s.skills} 项技能 / ${s.styles} 套风格包），${Math.round(s.bytes / 1024)}KB`,
      );
    }
  } else if (cmd === "check") {
    const p = await check();
    if (p.length) {
      console.error(`资产检查未通过（${p.length} 项）：\n` + p.map((x) => "  - " + x).join("\n"));
      process.exit(1);
    }
    console.log("资产检查通过：SKILL.md 技能包清单、frontmatter 与参考切片均与磁盘一致");
  } else {
    console.log("用法：node scripts/assets.mjs manifest | check [--root 目录]");
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
