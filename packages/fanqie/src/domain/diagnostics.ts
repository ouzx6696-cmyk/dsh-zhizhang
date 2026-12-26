/**
 * 番茄长篇纯 TypeScript 确定性诊断工具集（吸收 fanqie-novel-studio-pro 黑盒门禁理念，零外部依赖）：
 *  1. inspectSeam：去章题直连验接缝（微倒带重合短语、非跨多日章首报时天气、跨 >3 天误用"昨天/昨晚"）；
 *  2. tracePanels：按章序抽取【…】面板/属性行并检测数值回退线索，支撑并发子状态单调锁；
 *  3. compareStyleProfile：30/80/150 章阶段文风 X 光片（仅作诊断参考，严禁当写作 KPI）；
 *  4. auditBookRefs：溢出旧章号与失效引用单点审计。
 */
import type { Bible } from "../bible/types.js";
import type { BookVolume, ChapterOutlineItem } from "./plan-schemas.js";
import { countChineseWords } from "./chapter.js";
import { inspectChapterDualTrack, type DualTrackInspectOptions } from "./inspect.js";
import { DIAGNOSTIC_RULE_VERSION } from "./rules.js";
import {
  computeDriftTrend,
  detectCrossChapterCliches,
  detectSeamHomogeneity,
  findOverdueForeshadowing,
  type CrossChapterClicheAlert,
  type DriftTrendReport,
  type SeamHomogeneityAlert,
} from "./voice-baseline.js";

/** 全书查重，筛选范围只决定哪些重题需要显示。每一处保留原题和卷号。 */
export function inspectDuplicateTitles(
  rows: readonly { id: string; title: string; position: number }[],
  volumes: readonly Pick<BookVolume, "volume" | "startChapter" | "endChapter">[],
  targetIds?: ReadonlySet<string>,
) {
  const groups = new Map<
    string,
    { chapterId: string; position: number; quote: string; volume?: number }[]
  >();
  for (const row of rows) {
    const key = row.title
      .normalize("NFKC")
      .trim()
      .replace(/^(?:第[零〇一二三四五六七八九十百千万两\d]+[章回节卷][\s:、.-]*)+/, "")
      .replace(/\s/g, "");
    if (!key || key === "未命名") continue;
    const volume = volumes.find(
      (v) => v.startChapter <= row.position && v.endChapter >= row.position,
    )?.volume;
    const group = groups.get(key) ?? [];
    group.push({ chapterId: row.id, position: row.position, quote: row.title, volume });
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter(
      (group) =>
        group.length > 1 && (!targetIds || group.some((row) => targetIds.has(row.chapterId))),
    )
    .map((chapters) => ({
      chapters,
      crossVolume: new Set(chapters.map((c) => c.volume).filter((v) => v !== undefined)).size > 1,
      severity: "hint",
      ruleVersion: DIAGNOSTIC_RULE_VERSION,
      reason: "去章号后章题重复",
      fixHint: "核对是否有意回环，必要时突出本章独有的变化。",
    }));
}

export interface SeamDiagnostic {
  prevChapterId: string;
  currChapterId: string;
  prevTail: string;
  currHead: string;
  issues: Array<{
    kind: "micro_rewind" | "weather_opener" | "time_jump_yesterday";
    detail: string;
  }>;
}

const WEATHER_OPENER_RE =
  /^(?:次日|第二天|清晨|早上|午后|傍晚|夜幕降临|天色|晨光|阳光|乌云|细雨|微风|周[一二三四五六日天]|星期[一二三四五六日天])[^。\n]{0,28}(?:点|时分|天空|路面|阳光|微风|细雨|晨雾|月光)/;
const YESTERDAY_RE = /(?:昨天|昨晚|前天|昨夜)/;

function nonEmptyParagraphs(body: string): string[] {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** 去章题直连验接缝：检查上章末段与本章首段的微倒带、章首例行报时与跨多日"昨天"穿帮。 */
export function inspectSeam(input: {
  prevChapterId: string;
  currChapterId: string;
  prevBody: string;
  currBody: string;
  timeJumpWarning?: string;
}): SeamDiagnostic {
  const prevParas = nonEmptyParagraphs(input.prevBody);
  const currParas = nonEmptyParagraphs(input.currBody);
  const prevTail = prevParas.slice(-2).join("\n");
  const currHead = currParas.slice(0, 2).join("\n");
  const issues: SeamDiagnostic["issues"] = [];

  // 1. 微倒带检测：检查上章末 2 段与本章首 2 段是否存在 >= 10 个连续汉字重复
  const cleanPrev = prevTail.replace(/[^\u4e00-\u9fff]/g, "");
  const cleanCurr = currHead.replace(/[^\u4e00-\u9fff]/g, "");
  const windowLen = 10;
  if (cleanPrev.length >= windowLen && cleanCurr.length >= windowLen) {
    const prevGrams = new Set<string>();
    for (let i = 0; i <= cleanPrev.length - windowLen; i++)
      prevGrams.add(cleanPrev.slice(i, i + windowLen));
    for (let i = 0; i <= cleanCurr.length - windowLen; i++) {
      const gram = cleanCurr.slice(i, i + windowLen);
      if (prevGrams.has(gram)) {
        issues.push({
          kind: "micro_rewind",
          detail: `检测到跨章微倒带重复片段「${gram}…」，建议去掉章题直连删重。`,
        });
        break;
      }
    }
  }

  // 2. 非跨多日例行报时天气起手
  const firstPara = currParas[0] ?? "";
  if (!input.timeJumpWarning && WEATHER_OPENER_RE.test(firstPara)) {
    issues.push({
      kind: "weather_opener",
      detail: `章首疑似例行报时/气象空镜起手（「${firstPara.slice(0, 28)}…」），非跨多日跳切建议直咬上章末动作或对白。`,
    });
  }

  // 3. 跨 >3 天跳跃后误用"昨天/昨晚/前天"
  if (input.timeJumpWarning && YESTERDAY_RE.test(currHead)) {
    issues.push({
      kind: "time_jump_yesterday",
      detail: `热态账存在跨多日时间跳跃警示（${input.timeJumpWarning}），但本章开头出现了「昨天/昨晚/前天」。`,
    });
  }

  return {
    prevChapterId: input.prevChapterId,
    currChapterId: input.currChapterId,
    prevTail: prevTail.slice(-280),
    currHead: currHead.slice(0, 280),
    issues,
  };
}

export interface PanelTraceEntry {
  chapterId: string;
  position: number;
  line: string;
  key?: string;
  numericValue?: number;
}

export interface PanelTraceReport {
  totalPanels: number;
  entries: PanelTraceEntry[];
  monotonicAlerts: Array<{
    key: string;
    prevChapter: number;
    prevValue: number;
    currChapter: number;
    currValue: number;
    detail: string;
  }>;
}

const PANEL_LINE_RE = /【[^】\n]{2,120}】/g;
const PANEL_NUM_RE =
  /^【\s*([^：:【】\d]{1,18})[：:]\s*([+-]?\d+(?:\.\d+)?)\s*(%|点|级|阶|层|点积分|灵石|元|万)?/;

/** 按章序抽取【…】面板/属性行，并提示同类进度/等级/熟练度跨章倒退。 */
export function tracePanels(
  chapters: readonly { chapterId: string; position: number; body: string }[],
): PanelTraceReport {
  const sorted = [...chapters].sort((a, b) => a.position - b.position);
  const entries: PanelTraceEntry[] = [];
  const lastByKey = new Map<string, { position: number; value: number }>();
  const monotonicAlerts: PanelTraceReport["monotonicAlerts"] = [];

  for (const ch of sorted) {
    const matches = ch.body.match(PANEL_LINE_RE) ?? [];
    for (const raw of matches) {
      const m = PANEL_NUM_RE.exec(raw);
      const key = m?.[1]?.trim();
      const numVal = m?.[2] !== undefined ? Number(m[2]) : undefined;
      entries.push({
        chapterId: ch.chapterId,
        position: ch.position,
        line: raw,
        ...(key ? { key } : {}),
        ...(numVal !== undefined && Number.isFinite(numVal) ? { numericValue: numVal } : {}),
      });
      if (key && numVal !== undefined && Number.isFinite(numVal)) {
        const prev = lastByKey.get(key);
        const isMonotonicMetric = /(?:熟练|进度|经验|等级|修为|境界|好感|声望)/.test(key);
        if (prev && isMonotonicMetric && numVal < prev.value && ch.position > prev.position) {
          monotonicAlerts.push({
            key,
            prevChapter: prev.position,
            prevValue: prev.value,
            currChapter: ch.position,
            currValue: numVal,
            detail: `面板「${key}」第 ${ch.position} 章数值（${numVal}）低于第 ${prev.position} 章（${prev.value}），请核查是否并发子状态倒退。`,
          });
        }
        lastByKey.set(key, { position: ch.position, value: numVal });
      }
    }
  }

  return { totalPanels: entries.length, entries: entries.slice(0, 120), monotonicAlerts };
}

export interface StyleProfileMetrics {
  chapterCount: number;
  avgWords: number;
  avgParagraphChars: number;
  dialogueRatio: number;
  saidTagPerK: number;
}

export interface StyleProfileCompareReport {
  note: string;
  baseline: StyleProfileMetrics;
  recent: StyleProfileMetrics;
  driftSignals: string[];
}

const QUOTE_RE = /[“「][^”」\n]{1,300}[”」]/g;
const SAID_TAG_RE = /(?:说道|问道|笑道|冷笑道|沉声道|淡淡道|轻声道)[：:]/g;

function computeProfile(bodies: readonly string[]): StyleProfileMetrics {
  if (bodies.length === 0) {
    return {
      chapterCount: 0,
      avgWords: 0,
      avgParagraphChars: 0,
      dialogueRatio: 0,
      saidTagPerK: 0,
    };
  }
  let words = 0;
  let paraCount = 0;
  let paraChars = 0;
  let dialogueChars = 0;
  let saidCount = 0;
  for (const body of bodies) {
    const w = countChineseWords(body);
    words += w;
    const paras = nonEmptyParagraphs(body);
    paraCount += paras.length;
    paraChars += paras.reduce((s, p) => s + p.length, 0);
    const quotes = body.match(QUOTE_RE) ?? [];
    dialogueChars += quotes.reduce((s, q) => s + q.length, 0);
    saidCount += (body.match(SAID_TAG_RE) ?? []).length;
  }
  return {
    chapterCount: bodies.length,
    avgWords: Math.round(words / bodies.length),
    avgParagraphChars: paraCount > 0 ? Math.round(paraChars / paraCount) : 0,
    dialogueRatio: words > 0 ? Math.round((dialogueChars / words) * 1000) / 10 : 0,
    saidTagPerK: words > 0 ? Math.round((saidCount / (words / 1000)) * 10) / 10 : 0,
  };
}

/** 30/80/150 章阶段文风 X 光片：客观对照近期与早期基准章区，严禁当作写作 KPI。 */
export function compareStyleProfile(
  baselineBodies: readonly string[],
  recentBodies: readonly string[],
): StyleProfileCompareReport {
  const baseline = computeProfile(baselineBodies);
  const recent = computeProfile(recentBodies);
  const driftSignals: string[] = [];
  if (
    baseline.avgParagraphChars > 0 &&
    recent.avgParagraphChars > baseline.avgParagraphChars * 1.35
  ) {
    driftSignals.push(
      `近期平均段长（${recent.avgParagraphChars} 字）较早期基准（${baseline.avgParagraphChars} 字）明显变重，建议结合实读检查是否滑向报告腔或文字墙。`,
    );
  }
  if (recent.saidTagPerK > Math.max(4, baseline.saidTagPerK * 1.8)) {
    driftSignals.push(
      `近期光杆言说词密度（${recent.saidTagPerK}/千字）显著高于基准（${baseline.saidTagPerK}/千字），留意是否出现合规反噬应试腔。`,
    );
  }
  if (
    baseline.avgWords > 0 &&
    Math.abs(recent.avgWords - baseline.avgWords) > baseline.avgWords * 0.35
  ) {
    driftSignals.push(
      `近期平均章长（${recent.avgWords} 字）相对早期基准（${baseline.avgWords} 字）偏移超过 35%，请确认是否符合当前幕节奏意图。`,
    );
  }
  return {
    note: "本结果仅为 30/80/150 章阶段体检 X 光片；若实读鲜活顺畅，绝不为凑统计数字强行改稿。",
    baseline,
    recent,
    driftSignals,
  };
}

export interface RefAuditIssue {
  source: "hot_state" | "thread" | "rollup" | "outline" | "volume";
  refId: string;
  detail: string;
}

/** 单点溢出引用审计：清查超出当前最大章号或指向缺失章号的脏引用。 */
export function auditBookRefs(input: {
  maxChapterPosition: number;
  bible: Bible;
  volumes: readonly BookVolume[];
  outlines: readonly ChapterOutlineItem[];
}): { ok: boolean; maxChapterPosition: number; issues: RefAuditIssue[] } {
  const issues: RefAuditIssue[] = [];
  const maxPos = input.maxChapterPosition;

  if (input.bible.hotState && input.bible.hotState.asOfChapter > maxPos && maxPos > 0) {
    issues.push({
      source: "hot_state",
      refId: "hot-state",
      detail: `热态账 asOfChapter=${input.bible.hotState.asOfChapter} 超出当前最大章号 ${maxPos}。`,
    });
  }
  for (const t of input.bible.threads) {
    if (t.opened > maxPos && maxPos > 0) {
      issues.push({
        source: "thread",
        refId: t.id,
        detail: `伏笔「${t.title}」埋设章 ${t.opened} 超出当前最大章号 ${maxPos}。`,
      });
    }
    if (t.closedAt !== undefined && t.closedAt > maxPos && maxPos > 0) {
      issues.push({
        source: "thread",
        refId: t.id,
        detail: `伏笔「${t.title}」回收章 ${t.closedAt} 超出当前最大章号 ${maxPos}。`,
      });
    }
  }
  for (const r of input.bible.rollups ?? []) {
    if (r.endChapter > maxPos && maxPos > 0) {
      issues.push({
        source: "rollup",
        refId: r.id,
        detail: `阶段摘要「${r.title}」结束章 ${r.endChapter} 超出当前最大章号 ${maxPos}。`,
      });
    }
  }
  for (const v of input.volumes) {
    for (const act of v.acts ?? []) {
      if (
        act.startChapter !== undefined &&
        act.endChapter !== undefined &&
        act.endChapter < act.startChapter
      ) {
        issues.push({
          source: "volume",
          refId: act.id ?? `${v.volume}-${act.title}`,
          detail: `卷 ${v.volume} 幕「${act.title}」起止章号倒置（${act.startChapter}-${act.endChapter}）。`,
        });
      }
    }
  }
  const seenOutlinePos = new Set<number>();
  const entityNames = new Set<string>();
  for (const e of input.bible.entities) {
    entityNames.add(e.id.toLowerCase());
    if (e.name.trim()) entityNames.add(e.name.trim().toLowerCase());
    for (const alias of e.aliases) {
      if (alias.trim()) entityNames.add(alias.trim().toLowerCase());
    }
  }
  const threadKeys = new Set<string>();
  for (const t of input.bible.threads) {
    threadKeys.add(t.id.toLowerCase());
    if (t.title.trim()) threadKeys.add(t.title.trim().toLowerCase());
  }

  for (const o of input.outlines) {
    if (seenOutlinePos.has(o.position)) {
      issues.push({
        source: "outline",
        refId: `ch-${o.position}`,
        detail: `章纲存在重复章号第 ${o.position} 章（《${o.title}》）。`,
      });
    }
    seenOutlinePos.add(o.position);
    if (entityNames.size > 0) {
      for (const name of o.involvedEntities ?? []) {
        const key = name.trim().toLowerCase();
        if (key && !entityNames.has(key)) {
          issues.push({
            source: "outline",
            refId: `ch-${o.position}:${name}`,
            detail: `第 ${o.position} 章章纲引用了设定集不存在的人物/实体「${name}」。`,
          });
        }
      }
    }
    if (threadKeys.size > 0) {
      for (const tid of o.payoffThreads ?? []) {
        const key = tid.trim().toLowerCase();
        if (key && !threadKeys.has(key)) {
          issues.push({
            source: "outline",
            refId: `ch-${o.position}:${tid}`,
            detail: `第 ${o.position} 章章纲引用了伏笔台账不存在的线索「${tid}」。`,
          });
        }
      }
    }
  }

  for (const ov of findOverdueForeshadowing(input.bible.threads, maxPos)) {
    issues.push({
      source: "thread",
      refId: ov.threadId,
      detail: `逾期伏笔：${ov.message}`,
    });
  }

  return { ok: issues.length === 0, maxChapterPosition: maxPos, issues };
}

export interface RangeSeamsReport {
  seams: SeamDiagnostic[];
  homogeneityAlerts: SeamHomogeneityAlert[];
}

/** 批量相邻接缝核查 + 低噪结构同质化检测（连 ≥3 章时间跳转开篇 & 章尾模板套句）。 */
export function inspectRangeSeams(
  chapters: ReadonlyArray<{
    chapterId: string;
    position: number;
    body: string;
    timeJumpWarning?: string;
  }>,
): RangeSeamsReport {
  const ordered = [...chapters].sort((a, b) => a.position - b.position);
  const seams: SeamDiagnostic[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1];
    const curr = ordered[i];
    if (curr.position !== prev.position + 1) continue;
    seams.push(
      inspectSeam({
        prevChapterId: prev.chapterId,
        currChapterId: curr.chapterId,
        prevBody: prev.body,
        currBody: curr.body,
        timeJumpWarning: prev.timeJumpWarning,
      }),
    );
  }
  const homogeneityAlerts = detectSeamHomogeneity(ordered);
  return { seams, homogeneityAlerts };
}

export interface ActRadarReport {
  chapterCount: number;
  seamIssues: SeamDiagnostic[];
  homogeneityAlerts: SeamHomogeneityAlert[];
  driftTrend: DriftTrendReport | null;
  crossChapterCliches: CrossChapterClicheAlert[];
  track1Summary: {
    flaggedChapters: number;
    topCodes: Array<{ code: string; count: number }>;
  };
  track2Summary: {
    flaggedChapters: number;
    topCodes: Array<{ code: string; count: number }>;
  };
}

/** 浏览器安全的本幕漂移、起收同质与双轨汇总雷达（供 ActContinuousReader 1ms 本地计算）。 */
export function inspectActRadar(
  chapters: ReadonlyArray<{
    chapterId: string;
    position: number;
    title?: string;
    body: string;
    timeJumpWarning?: string;
  }>,
  opts: DualTrackInspectOptions = {},
): ActRadarReport {
  const ordered = [...chapters].sort((a, b) => a.position - b.position);
  const { seams, homogeneityAlerts } = inspectRangeSeams(ordered);
  const t1Counts = new Map<string, number>();
  const t2Counts = new Map<string, number>();
  let t1Flagged = 0;
  let t2Flagged = 0;

  const driftRows = [];
  const clicheRows = [];
  for (const ch of ordered) {
    const dt = inspectChapterDualTrack(ch.body, {
      ...opts,
      title: ch.title,
      expectedPosition: ch.position,
    });
    if (dt.track1.length > 0) t1Flagged += 1;
    if (dt.track2.length > 0) t2Flagged += 1;
    for (const d of dt.track1) t1Counts.set(d.code, (t1Counts.get(d.code) ?? 0) + 1);
    for (const d of dt.track2) t2Counts.set(d.code, (t2Counts.get(d.code) ?? 0) + 1);
    driftRows.push({
      chapterId: ch.chapterId,
      hanCount: dt.hanCount,
      avgParaHan: dt.rhythm.avgParaHan,
      structColloqPer1k: dt.rhythm.structColloqPer1k,
      modalColloqPer1k: dt.rhythm.modalColloqPer1k,
    });
    clicheRows.push({
      chapterId: ch.chapterId,
      position: ch.position,
      firstOrderMatches: dt.firstOrderMatches,
    });
  }

  const crossChapterCliches = detectCrossChapterCliches(clicheRows);
  for (const item of crossChapterCliches) {
    t2Counts.set(item.code, (t2Counts.get(item.code) ?? 0) + 1);
  }
  const toTop = (map: Map<string, number>) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([code, count]) => ({ code, count }));

  return {
    chapterCount: ordered.length,
    seamIssues: seams.filter((s) => s.issues.length > 0),
    homogeneityAlerts,
    driftTrend: computeDriftTrend(driftRows),
    crossChapterCliches,
    track1Summary: { flaggedChapters: t1Flagged, topCodes: toTop(t1Counts) },
    track2Summary: { flaggedChapters: t2Flagged, topCodes: toTop(t2Counts) },
  };
}
