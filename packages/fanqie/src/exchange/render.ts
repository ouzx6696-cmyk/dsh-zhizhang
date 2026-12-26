import { arr } from "@zhizhang/core/schema";
import { validateBible } from "../bible/io.js";
import { formatChapterId as cid } from "../commands/import-numerals.js";
import {
  BookCardFileSchema,
  BookFoundationSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
} from "../domain/plan-schemas.js";
import { normalizeVolumes } from "../domain/plan.js";
import type { WorkMeta } from "../storage/work.js";
import { bytes, type Files } from "./files.js";
import { names, text } from "./standard.js";

export const rawJson = (files: Files, name: string): unknown =>
  JSON.parse(files.get(name)?.toString("utf8") ?? "null");
const one = (s?: string) => s?.replace(/[\r\n]+/g, " ").trim() ?? "";
const row = (...cells: (string | undefined)[]) =>
  `| ${cells.map((c) => one(c).replaceAll("|", "｜")).join(" | ")} |`;
export function renderDocuments(native: Files, meta: WorkMeta, published: number) {
  const bible = validateBible(rawJson(native, "bible/bible.json"));
  const card = native.has("plan/card.json")
    ? BookCardFileSchema(rawJson(native, "plan/card.json"))
    : undefined;
  const foundation = native.has("plan/foundation.json")
    ? BookFoundationSchema(rawJson(native, "plan/foundation.json"))
    : undefined;
  const volumes = normalizeVolumes(
    arr(BookVolumeSchema)(rawJson(native, "plan/structure.json") ?? []),
  );
  const chapters = arr(ChapterOutlineSchema)(rawJson(native, "plan/outline.json") ?? []);
  const w = meta.writing,
    f = w?.flavor,
    len = w?.chapterLength;
  const cfg = {
    title: meta.title,
    genre: card?.genre || meta.tags?.[0] || w?.story || "",
    carrier: w?.carrier || "mobile",
    rhythm: w?.pace || card?.pace || "steady",
    register: w?.register || "",
    chapter_words: String(len ? `${len.min}-${len.max}` : meta.settings.targetWords),
    chapters_dir: "正文",
    daily_target: String(meta.dailyTargetChars ?? 6000),
    published_chapter: String(published),
    ignore_names: w?.nameExemptions?.join(",") || "",
  };
  const files: Files = new Map();
  files.set(
    "book.yaml",
    bytes(
      Object.entries(cfg)
        .map(([key, value]) => `${key}: ${one(value)}\n`)
        .join(""),
    ),
  );
  const put = (name: string, parts: (string | undefined)[]) =>
    files.set(name, bytes(parts.filter(Boolean).join("\n") + "\n"));
  put(names.flavor, [
    "# 风味契约",
    "\n## 叙述目光与实物落点",
    f?.gaze,
    bible.style.contract,
    "\n## 本世界活人温度抓手",
    f?.warmth,
    "\n## 推演、视角与对话礼仪",
    `- 视角与切镜：${one(f?.camera)}`,
    `- 对白与称谓：${one(f?.dialogue)}`,
    `- 读者约定：${one(w?.agreement)}`,
    "\n## 破味词禁区",
    `- 跨语域破味词：${f?.hardBans?.join("、") ?? ""}`,
    `- 语境复核词：${f?.reviewTerms?.join("、") ?? ""}`,
    `- 豁免词：${f?.exemptions?.join("、") ?? ""}`,
    `- 例外说明：${one(f?.exceptions)}`,
    ...(f?.strict !== undefined ? [`- 严格风味检查：${f.strict ? "是" : "否"}`] : []),
    "\n## 冷启动质感锚点",
    f?.anchor,
  ]);
  const cards = bible.entities.filter((e) => e.kind === "character");
  put(names.cast, [
    "# 人物库",
    "\n## 核心人物",
    ...cards
      .filter((e) => !e.role || e.role === "core")
      .map(
        (e) =>
          `\n### ${one(e.name)}\n${e.summary}\n- 常用称呼：${e.aliases.join("、")}\n- 说话分寸：${one(e.voiceAnchor)}\n- 远期演进与未揭底牌：${one(e.hiddenCard)}`,
      ),
    "\n## 常驻小人物名录",
    "| 姓名与称呼 | 身份与营生 | 最在乎什么 | 说话与动作特征 |",
    "|---|---|---|---|",
    ...cards
      .filter((e) => e.role === "regular")
      .map((e) => row(e.name, e.summary, e.locked.join("、"), e.voiceAnchor)),
    "\n## 归档与退场人物",
    "| 姓名与称呼 | 退场章号与去向 | 留存的关系或伏笔 |",
    "|---|---|---|",
    ...cards
      .filter((e) => e.role === "exited")
      .map((e) => row(e.name, e.summary, e.related?.join("、"))),
  ]);
  put(names.bible, [
    "# 作品设定",
    "\n## 创作基因",
    card?.hook,
    card?.readerPromise,
    foundation?.coreConflict,
    foundation?.worldview,
    "\n## 锁定边界",
    foundation?.locks?.join("\n"),
    "\n## 世界刻度",
    foundation?.powerSystem,
    "\n## 规则与势力",
    ...bible.entities
      .filter((e) => e.kind !== "character")
      .map((e) => `\n### ${one(e.name)}\n${e.summary}\n${e.locked.join("\n")}`),
    "\n## 原生样段",
    ...(bible.style.nativeSamples ?? [])
      .filter((s) => {
        const source = [...native.keys()].find(
          (k) => /^chapters\//.test(k) && Number(/\d+/.exec(k)?.[0]) === s.chapter,
        );
        return (
          source &&
          text(native, source).includes(s.revision) &&
          text(native, source).includes(s.quote)
        );
      })
      .map((s, i) => `\n### 切片 ${i + 1}（来源：${cid(s.chapter)}）\n${s.quote}`),
  ]);
  const acts = volumes.flatMap((v) => v.acts);
  const label = (a: (typeof acts)[number]) =>
    `${one(a.title).replace(/^第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*幕\s*/u, "")}（${cid(a.startChapter)}-${cid(a.endChapter)}）`;
  const volumeLabel = (v: (typeof volumes)[number]) =>
    `${one(v.title).replace(/^第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*卷\s*/u, "")}（${cid(v.startChapter)}-${cid(v.endChapter)}）`;
  put(names.outline, [
    "# 故事规划",
    "\n## 全书总盘与卷纲",
    card?.sellingPoints.join("、"),
    "| 卷次与章区 | 本卷核心看点 | 上卷赢来的条件 | 本卷最大兑现 | 下卷更换玩法的原因 |",
    "|---|---|---|---|---|",
    ...volumes.map((v) =>
      row(`第${v.volume}卷 ${volumeLabel(v)}`, v.summary, v.entryCondition, v.exitGoal, ""),
    ),
    "\n## 单卷分幕",
    "| 幕次 | 幕名与章区 | 冲突核心 | 各方原本打算 | 与前幕不同的解法 | 预期留下的后果 |",
    "|---|---|---|---|---|---|",
    ...acts.map((a) =>
      row(`第${a.index}幕`, label(a), a.goal, a.antagonistAgenda, a.escalation, a.climax),
    ),
    "\n## 单幕幕纲",
    ...acts.map(
      (a) =>
        `\n### 第${a.index}幕 ${label(a)}\n- 本卷收官：${a.volumeEnd ? "是" : "否"}\n- 冲突核心：${one(a.goal)}\n- 幕初→幕末状态变更合同：${one(a.stateLockIn)} → ${one(a.stateLockOut)}`,
    ),
    "\n## 单章轻章纲",
    ...chapters.map(
      (c) =>
        `\n### ${cid(c.position)}\n- 接续：${one(c.continuity)}\n- 视角：${one(c.pov)}\n- 本章兑现与揭示上限：${one(c.revealLimit)}\n- 章题：${one(c.title)}\n- 核心主戏：${one(c.synopsis)}\n- 冲突：${one(c.conflict)}\n- 章末钩子：${one(c.hook)}\n- 闭合条件与可见结果：${one(c.closing)}\n- 前置条件：${c.prerequisites?.join("、") ?? ""}\n- 本场召唤清单：\n  - 出场人物：${(c.characters ?? c.involvedEntities ?? []).join("、")}\n  - 动用规则与器物：${c.rules?.join("、") ?? ""}`,
    ),
  ]);
  put(names.acts, [
    "# 幕次总结",
    "\n## 未结伏笔与旧账",
    ...bible.threads
      .filter((t) => t.status === "open" && (!t.confirmation || t.confirmation === "confirmed"))
      .map((t) => `- ${cid(t.opened)} ${one(t.title)}`),
    "\n## 各幕总结",
    ...(bible.rollups ?? [])
      .filter((a) => a.scope === "act" && (!a.confirmation || a.confirmation === "confirmed"))
      .sort((a, b) => a.endChapter - b.endChapter)
      .map((a) => `\n### 截至 ${cid(a.endChapter)}\n${a.summary}`),
  ]);
  return { files, cfg };
}
