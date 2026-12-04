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
    for (let i = 0; i <= cleanCurr.length - windowLen; i += 2) {
      const gram = cleanCurr.slice(i, i + windowLen);
      if (cleanPrev.includes(gram)) {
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
  for (const o of input.outlines) {
    if (seenOutlinePos.has(o.position)) {
      issues.push({
        source: "outline",
        refId: `ch-${o.position}`,
        detail: `章纲存在重复章号第 ${o.position} 章（《${o.title}》）。`,
      });
    }
    seenOutlinePos.add(o.position);
  }

  return { ok: issues.length === 0, maxChapterPosition: maxPos, issues };
}
