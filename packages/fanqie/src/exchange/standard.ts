import { decodeTextBytes } from "@zhizhang/core/text";
import { formatChapterId as cid, parseChineseNumber } from "../commands/import-numerals.js";
import { checkRelative, invalid, snapshot, type Files, type SkillExchangeReport } from "./files.js";

export const names = {
  flavor: "设定/风味契约.md",
  cast: "设定/人物.md",
  bible: "设定/作品设定.md",
  outline: "大纲/全书规划.md",
  acts: "大纲/幕次总结.md",
};
export const text = (files: Files, name: string) =>
  decodeTextBytes(files.get(name) ?? Buffer.alloc(0)).text.replace(/\r\n?/g, "\n");
export const terms = (value: string) =>
  value
    .split(/[，、,；;]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const configKeys = [
  "title",
  "genre",
  "carrier",
  "rhythm",
  "register",
  "chapter_words",
  "chapters_dir",
  "daily_target",
  "published_chapter",
  "ignore_names",
];
function config(raw: string, r?: SkillExchangeReport) {
  const cfg: Record<string, string> = Object.create(null);
  for (const line of raw.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^\s*([^:]+):\s*(.*)$/.exec(line);
    if (!match || !configKeys.includes(match[1].trim())) {
      r?.losses.push(`未映射的配置行保留在来源副本中 ${line.split(":")[0]}`);
      continue;
    }
    const key = match[1].trim();
    if (Object.hasOwn(cfg, key)) invalid(`配置键重复 ${key}`);
    cfg[key] = match[2]
      .replace(/\s+#.*$/, "")
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return cfg;
}
export async function readLibrary(root: string) {
  const initial = await snapshot(root, (n) => n === "book.yaml");
  if (!initial.has("book.yaml")) invalid("缺少 book.yaml");
  const folder = checkRelative(config(text(initial, "book.yaml")).chapters_dir || "正文");
  if (/^(草稿|大纲|设定|book\.yaml)(\/|$)/i.test(folder) || folder.startsWith("."))
    invalid(`正文路径冲突 ${folder}`);
  const files = await snapshot(root, (name, isDir) => {
    if (name === "book.yaml") return true;
    if (isDir && folder.startsWith(name + "/")) return true;
    if (!/^(设定|大纲|草稿)(\/|$)/.test(name) && name !== folder && !name.startsWith(folder + "/"))
      return false;
    return isDir || /\.(md|txt)$/i.test(name);
  });
  const initialConfig = initial.get("book.yaml");
  if (!initialConfig || !files.get("book.yaml")?.equals(initialConfig))
    invalid("读取时配置发生变化");
  return files;
}
export interface Manuscript {
  id: string;
  title: string;
  body: string;
  path: string;
  position: number;
}
export function parseLibrary(files: Files, r: SkillExchangeReport) {
  const cfg = config(text(files, "book.yaml"), r);
  const folder = checkRelative(cfg.chapters_dir || "正文");
  r.title = cfg.title || "";
  if (!r.title || r.title.length > 100) r.blockingReasons.push("书名应为 1 至 100 字");
  const published = parseChineseNumber(cfg.published_chapter || "0");
  if (published === null || !Number.isSafeInteger(published) || published < 0)
    r.blockingReasons.push("已发章号无效");
  r.publishedChapter = published ?? 0;
  const docs: Manuscript[] = [];
  const extras: string[] = [];
  const drafts: string[] = [];
  for (const [key, name] of Object.entries(names))
    if (
      !files.has(name) &&
      !(
        key === "outline" &&
        [...files.keys()].some((n) => n.startsWith("大纲/") && n !== names.acts)
      )
    )
      r.warnings.push(`缺少模板 ${name}`);
  for (const name of files.keys()) {
    if (name.startsWith("草稿/")) {
      drafts.push(name);
      continue;
    }
    if (!name.startsWith(folder + "/")) continue;
    const stem = name.slice(folder.length + 1).replace(/\.(?:md|txt)$/i, "");
    if (/^(楔子|序章|前言|番外|附录|后记|感言|完本感言|C0+$)/i.test(stem)) {
      extras.push(name);
      r.warnings.push(`${name} 独立保留，不占正文章号`);
      continue;
    }
    const match =
      /^(?:C(\d+)|第\s*([0-9一二三四五六七八九十百千万零〇两]+)\s*章|(\d+)(?:[\s._-]|$))/i.exec(
        stem,
      );
    if (!match) {
      r.losses.push(`未识别章号，仅保留来源副本 ${name}`);
      continue;
    }
    const position = parseChineseNumber(match[1] || match[2] || match[3]);
    if (!position || !Number.isSafeInteger(position) || stem.includes("/")) {
      r.losses.push(`未识别章号，仅保留来源副本 ${name}`);
      continue;
    }
    const id = cid(position);
    const raw = text(files, name);
    if (raw.includes("\ufffd")) r.blockingReasons.push(`疑似损坏的编码 ${name}`);
    const heading =
      /^(?:[ \t]*\n){0,4}[ \t]*(?:#+[ \t]*)?第\s*([0-9一二三四五六七八九十百千万零〇两]+)\s*章[ \t：:．.、_-]*([^\n]*)(?:\n|$)/.exec(
        raw,
      );
    const simple = /^(?:[ \t]*\n){0,4}[ \t]*# ([^\n]*)(?:\n|$)/.exec(raw);
    if (heading && parseChineseNumber(heading[1]) !== position)
      r.blockingReasons.push(`文件与章题章号不符 ${name}`);
    const title = (
      heading?.[2] ??
      simple?.[1] ??
      stem.slice(match[0].length).replace(/^[ ._-]+/, "")
    ).trim();
    const body = raw
      .slice((heading ?? simple)?.[0].length ?? 0)
      .replace(/^(?:[ \t]*\n)+/, "")
      .trimEnd();
    if (!body) r.blockingReasons.push(`空章 ${name}`);
    docs.push({ id, position, title, body, path: name });
  }
  docs.sort((a, b) => a.position - b.position);
  let prev = 0;
  for (const doc of docs) {
    if (prev === doc.position)
      r.blockingReasons.push(`重号 ${doc.id}，请先在副本中处理 ${doc.path}`);
    if (prev + 1 < doc.position)
      r.warnings.push(`缺章 ${cid(prev + 1)} 至 ${cid(doc.position - 1)}，保留原号`);
    prev = doc.position;
  }
  if (prev < r.publishedChapter)
    r.warnings.push(`已发范围至 ${cid(r.publishedChapter)}，超过现有正文`);
  if (drafts.length) r.mappings.push(`草稿 ${drafts.length} 份独立保留，不推断候选谱系`);
  return { cfg, docs, drafts, extras, folder };
}
export function compareDocs(left: Manuscript[], right: Manuscript[]) {
  const signature = (list: Manuscript[]) =>
    list.map((d) => [
      d.position,
      d.title,
      d.body
        .replace(/\r\n?/g, "\n")
        .replace(/^(?:[ \t]*\n)+/, "")
        .trimEnd(),
    ]);
  if (JSON.stringify(signature(left)) !== JSON.stringify(signature(right)))
    invalid("读回章序、章题或正文不一致");
}
