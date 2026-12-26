import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { arr } from "@zhizhang/core/schema";
import { EMPTY_BIBLE, serializeBibleDocument } from "../bible/io.js";
import type { BibleOp, Entity } from "../bible/types.js";
import { formatChapterId as cid, parseChineseNumber } from "../commands/import-numerals.js";
import {
  BookVolumeSchema,
  ChapterOutlineSchema,
  type BookVolume,
  type ChapterOutlineItem,
} from "../domain/plan-schemas.js";
import { WorkMetaSchema } from "../storage/work.js";
import { bytes, json, type Files, type SkillExchangeReport } from "./files.js";
import { names, terms, text } from "./standard.js";

function blocks(raw: string, level: number) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/(?=^#{1,3} )/m)
    .filter((s) => s.startsWith("#".repeat(level) + " "))
    .map((s) => {
      const [head, ...lines] = s.split("\n");
      return { title: head.slice(level + 1).trim(), body: lines.join("\n").trim() };
    });
}
function field(raw: string, key: RegExp) {
  return fields(raw, key)[0] || "";
}
function colonField(raw: string, key: RegExp) {
  for (const line of raw.split("\n")) {
    const match = /^\s*(?:[-*]\s*)?([^：:]+)[：:]\s*(.+)$/.exec(line);
    if (match && key.test(match[1])) return match[2].trim();
  }
  return "";
}
function fields(raw: string, key: RegExp) {
  return raw.split("\n").flatMap((line) => {
    const m = /^\s*[-*]\s*([^：:]+)[：:]\s*(.+)$/.exec(line);
    return m && key.test(m[1]) ? [m[2].trim()] : [];
  });
}
function rows(raw: string) {
  return raw
    .split("\n")
    .filter((s) => s.startsWith("|") && !s.includes("---"))
    .slice(1)
    .map((s) =>
      s
        .split("|")
        .slice(1, -1)
        .map((x) => x.trim()),
    );
}
function section(raw: string, key: RegExp) {
  return blocks(raw, 2).find((b) => key.test(b.title))?.body ?? "";
}
function flavor(raw: string, r: SkillExchangeReport) {
  const clean = (s: string) => {
    const value = s
      .split("\n")
      .filter((l) => !/[：:]\s*$/.test(l))
      .join("\n")
      .trim();
    if (value.length > 600) r.losses.push("风味条目超过 600 字，完整内容保留在来源副本");
    return value.slice(0, 600) || undefined;
  };
  const bans = section(raw, /破味词/);
  const viewpoint = section(raw, /推演|视角|对话/);
  const six =
    (
      blocks(raw, 2).find((block) => /六维风味/.test(block.title)) ??
      blocks(raw, 3).find((block) => /六维风味/.test(block.title))
    )?.body ?? "";
  const strict = fields(bans, /严格/)[0];
  return {
    gaze: clean(section(raw, /叙述目光|实物落点/) || colonField(six, /叙述目光|实物落点/)),
    warmth: clean(section(raw, /温度/) || colonField(six, /温度/)),
    camera: clean(
      fields(viewpoint, /推演|视角|切镜/).join("\n") || colonField(six, /推演|视角|切镜/),
    ),
    dialogue: clean(field(viewpoint, /对白|称谓|对话/) || colonField(six, /对话|对白|称谓/)),
    exceptions: clean(field(bans, /例外说明/)),
    anchor: clean(section(raw, /冷启动/)),
    hardBans: fields(bans, /破味|穿帮|禁词/).flatMap(terms),
    reviewTerms: fields(bans, /复核|观察/).flatMap(terms),
    exemptions: fields(bans, /豁免/).flatMap(terms),
    ...(strict !== undefined ? { strict: /^(?:是|开启|严格|true|1)$/i.test(strict) } : {}),
  };
}
const range = /C?(\d+)\s*[-–~～至]\s*C?(\d+)/i;
function directions(body: string) {
  return {
    continuity: field(body, /接续/) || undefined,
    pov: field(body, /视角/) || undefined,
    revealLimit: field(body, /揭示上限/) || undefined,
    closing: field(body, /闭合条件|结束位置/) || undefined,
    prerequisites: terms(field(body, /前置条件/)),
    characters: terms(field(body, /出场人物/)),
    rules: terms(field(body, /动用规则/)),
    volumeEnd: field(body, /本卷收官/) === "是",
  };
}
function plans(files: Files, r: SkillExchangeReport) {
  const volumes: BookVolume[] = [];
  const outline: ChapterOutlineItem[] = [];
  const plans = [...files.keys()].filter(
    (name) => name.startsWith("大纲/") && name !== names.acts && name.endsWith(".md"),
  );
  for (const name of plans) {
    const raw = text(files, name);
    for (const [title, summary, entryCondition, exitGoal] of rows(section(raw, /总盘|卷纲/))) {
      const m = range.exec(title);
      if (!m || !summary) continue;
      const volume = Number(/第?(\d+)卷/.exec(title)?.[1] ?? volumes.length + 1);
      if (!volumes.some((v) => v.volume === volume))
        volumes.push({
          volume,
          title: title
            .replace(range, "")
            .replace(/^第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*卷\s*/u, "")
            .replace(/[()（）]/g, "")
            .trim(),
          summary,
          entryCondition,
          exitGoal,
          startChapter: +m[1],
          endChapter: +m[2],
          acts: [],
        });
    }
  }
  for (const name of plans) {
    const raw = text(files, name);
    const table = rows(section(raw, /单卷分幕/));
    for (const { title, body } of blocks(raw, 3)) {
      const chapter = /^C(\d+)(?:\s|$)/i.exec(title);
      if (chapter) {
        const position = +chapter[1];
        const synopsis = field(body, /核心主戏|概要/);
        if (!synopsis || !position) {
          r.losses.push(`${name} ${title} 缺主戏，仅保留原文`);
          continue;
        }
        if (outline.some((c) => c.position === position)) {
          r.blockingReasons.push(`章纲重号 ${title}`);
          continue;
        }
        const details = directions(body);
        outline.push({
          position,
          title: field(body, /章题/) || title,
          synopsis,
          conflict: field(body, /冲突|本章兑现/) || synopsis,
          hook: field(body, /章末钩子|闭合条件|结束位置/) || synopsis,
          ...details,
        });
      } else if (/^第.+幕/.test(title)) {
        const m = range.exec(title);
        if (!m) continue;
        const startChapter = +m[1],
          endChapter = +m[2];
        const row = table.find((a) => range.exec(a[1])?.[1] === m[1]);
        const goal = field(body, /冲突核心|机遇|压力/) || row?.[2];
        if (!goal) continue;
        let v = volumes.find((v) => v.startChapter <= startChapter && endChapter <= v.endChapter);
        if (!v) {
          const volume = Number(/第?(\d+)卷/.exec(name)?.[1] ?? 1);
          v = volumes.find((v) => v.volume === volume);
          if (!v) {
            v = {
              volume,
              title: `第${volume}卷`,
              summary: goal,
              startChapter,
              endChapter,
              acts: [],
            };
            volumes.push(v);
          }
          v.startChapter = Math.min(startChapter, v.startChapter);
          v.endChapter = Math.max(endChapter, v.endChapter);
        }
        v.acts = v.acts ?? [];
        v.acts.push({
          title: title
            .split(/[（(]/)[0]
            .trim()
            .replace(/^第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*幕\s*/u, ""),
          startChapter,
          endChapter,
          goal,
          antagonistAgenda: row?.[3],
          escalation: row?.[4],
          climax: row?.[5],
          stateLockOut: field(body, /状态变更合同/) || undefined,
          ...directions(body),
        });
      }
    }
  }
  if (plans.length)
    r.mappings.push(`规划 ${plans.length} 份 → ${volumes.length} 卷、${outline.length} 条章纲`);
  return {
    volumes: arr(BookVolumeSchema)(volumes),
    outline: arr(ChapterOutlineSchema)(outline.sort((a, b) => a.position - b.position)),
  };
}
function pendingBible(files: Files, at: string, r: SkillExchangeReport, volumes: BookVolume[]) {
  const bible = structuredClone(EMPTY_BIBLE);
  const provenance = { source: "plan" as const, at };
  const pending = (op: BibleOp) =>
    bible.pending.push({ id: `exchange-${bible.pending.length + 1}`, op, located: false });
  function entity(name: string, summary: string, kind: Entity["kind"], role?: Entity["role"]) {
    if (!name || !summary || name.startsWith("[")) return;
    const hiddenCard = field(summary, /远期演进|未揭底牌/);
    pending({
      type: "entity.upsert",
      entity: {
        id: `exchange-entity-${bible.pending.length + 1}`,
        kind,
        name,
        role,
        aliases: [],
        summary: summary.replace(/^\s*-\s*(远期演进|未揭底牌).*$/gm, "").trim(),
        hiddenCard: hiddenCard || undefined,
        locked: [],
        provenance,
      },
    });
  }
  const cast = text(files, names.cast);
  for (const b of blocks(cast, 3))
    entity(b.title.split(/[（(]/)[0].trim(), b.body, "character", "core");
  for (const [key, role] of [
    [/小人物/, "regular"],
    [/退场|归档/, "exited"],
  ] as const)
    for (const [name, ...cells] of rows(section(cast, key)))
      entity(name, cells.join("；"), "character", role);
  const settings = text(files, names.bible);
  for (const b of blocks(settings, 2))
    if (/创作基因|锁定边界|世界刻度/.test(b.title))
      entity(
        b.title,
        b.body
          .split("\n")
          .filter((l) => !/[：:]$/.test(l))
          .join("\n")
          .trim(),
        "rule",
      );
  for (const b of blocks(settings, 3)) {
    if (/^切片/.test(b.title)) {
      if (b.body) pending({ type: "style.voice_sample", sample: b.body });
    } else entity(b.title, b.body, "rule");
  }
  const acts = text(files, names.acts);
  for (const line of section(acts, /未结伏笔|活伏笔/).split("\n")) {
    const opened = Number(/C(\d+)/i.exec(line)?.[1]);
    if (opened)
      pending({
        type: "thread.upsert",
        thread: {
          id: `exchange-thread-${bible.pending.length + 1}`,
          title: line.replace(/^[-*]\s*/, ""),
          kind: "foreshadow",
          opened,
          beats: [],
          status: "open",
        },
      });
  }
  let start = 1;
  for (const b of blocks(acts, 3)) {
    const end = Number(/^截至\s*C(\d+)$/i.exec(b.title)?.[1]);
    if (!end || !b.body) continue;
    const volume = volumes.find((v) => v.startChapter <= end && end <= v.endChapter)?.volume ?? 1;
    pending({
      type: "rollup.upsert",
      rollup: {
        id: `exchange-act-${cid(end)}`,
        scope: "act",
        volume,
        title: b.title,
        startChapter: Math.min(start, end),
        endChapter: end,
        summary: b.body,
        keyTurns: [],
        openThreads: [],
        provenance,
      },
    });
    start = end + 1;
  }
  if (bible.pending.length)
    r.warnings.push(
      `设定、样段、伏笔与幕总结共 ${bible.pending.length} 条缺少正文凭证，已列为待核对`,
    );
  return serializeBibleDocument(bible);
}
export function mapNative(
  files: Files,
  cfg: Record<string, string>,
  r: SkillExchangeReport,
  workId: string,
  at: string,
) {
  const output: Files = new Map();
  const wordParts = (cfg.chapter_words || "2200")
    .split(/[-–~～]/)
    .map((n) => parseChineseNumber(n));
  const wordFloor = wordParts[0] ?? 2200;
  const wordCeil = wordParts[1] ?? wordFloor;
  const chapterLength =
    wordParts.length > 1 && wordCeil >= wordFloor ? { min: wordFloor, max: wordCeil } : undefined;
  const targetWords = chapterLength
    ? Math.round((chapterLength.min + chapterLength.max) / 2)
    : wordFloor;
  const dailyTargetChars = parseChineseNumber(cfg.daily_target || "6000");
  const meta = WorkMetaSchema({
    format: FORMAT_VERSION,
    id: workId,
    title: r.title,
    created: at,
    updatedAt: at,
    profile: "default",
    grade: "standard",
    tags: cfg.genre ? [cfg.genre] : [],
    dailyTargetChars,
    publishedThrough: r.publishedChapter ? cid(r.publishedChapter) : undefined,
    settings: {
      requireEditorPass: false,
      targetWords,
      previousTextMode: "auto",
    },
    writing: {
      pace: cfg.rhythm || "steady",
      register: cfg.register,
      carrier: cfg.carrier,
      ...(chapterLength ? { chapterLength } : {}),
      ...(colonField(text(files, names.flavor), /读者约定|读者协议/)
        ? { agreement: colonField(text(files, names.flavor), /读者约定|读者协议/) }
        : {}),
      nameExemptions: terms(cfg.ignore_names ?? ""),
      flavor: flavor(text(files, names.flavor), r),
    },
  });
  const { volumes, outline } = plans(files, r);
  output.set("work.json", json(meta));
  output.set("plan/structure.json", json(volumes));
  output.set("plan/outline.json", json(outline));
  output.set("bible/bible.json", bytes(pendingBible(files, at, r, volumes)));
  r.mappings.push(
    "book.yaml → 作品配置与写作偏好",
    "设定/风味契约.md → 单书风味",
    "设定与大纲按原始相对路径留存于 sources/skill-library",
  );
  r.losses.push("自由段落、未标注章号的伏笔和非标准字段保留原文，未自动认定为故事事实");
  return output;
}
