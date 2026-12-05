/**
 * 头条六维质检评分引擎（纯 TypeScript 实现）。
 */
import {
  AI_WORDS,
  ALONG_CAP,
  ALONG_PEN,
  BILL_RE,
  BUZZ_WORDS,
  CONVERT_RE,
  DRIVERS,
  EMPTY_END,
  HUMAN_MARKERS,
  IDENTITY_LEAK,
  IDENTITY_LEAK_CONTEXT_RE,
  INTERACT,
  LONG_BUDGET_SCALE,
  LOW_NUMBER_DRIVERS,
  NUM_RE,
  NUMBER_CREDIT_FLOOR,
  OPEN_TPL,
  PARTICLE_RE,
  PRONOUN_STRIP,
  SAMPLE_NAMES,
  STRUCTURE_BASE,
  T1_PATTERNS,
  T2_WORDS,
  TITLE_MAX,
} from "./constants.js";
import { evaluateCompliance } from "./qa-compliance.js";
import { countTitleLength } from "./text-length.js";
import { clamp, cnLen, countMatches, countStr, splitSents, titleScore } from "./qa-parse.js";
import { buildQaReport, type QaItem, type QaReport } from "./qa-report.js";

export type { QaItem, QaReport };

const LOW_NUMBER_DRIVER_SET = new Set<string>(LOW_NUMBER_DRIVERS);
const INTERACT_RE = new RegExp(INTERACT);
const NUM_RE_COMPILED = new RegExp(NUM_RE);

export function analyzeManuscript(input: {
  title: string;
  headings: string[];
  paras: string[];
  images: number;
  mode?: string;
  driver?: string;
  extStart?: string;
  hpos?: Array<[string, number]>;
  line?: string;
  names?: readonly string[];
  bold?: number;
}): QaReport {
  const mode = input.mode;
  const micro = mode === "micro";
  const story = input.driver === "故事型" || input.line === "故事线";
  const { title, headings, paras, images } = input;
  const text = paras.join("\n");
  const scan = micro ? [...headings, text].join("\n") : [title, ...headings, text].join("\n");
  const chars = text.replace(/\s/g, "").length;
  const sents = splitSents(text);
  const lens = sents.map(cnLen);
  const avg = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0;
  const variance = lens.length
    ? Math.sqrt(lens.reduce((sum, x) => sum + (x - avg) ** 2, 0) / lens.length)
    : 0;

  const unfilled = [...scan.matchAll(/\{[^{}\n]{1,10}\}/g)].map((m) => m[0]).slice(0, 5);
  const pronounMix = paras.filter((p) => {
    const cleaned = p.replace(PRONOUN_STRIP, "");
    return cleaned.includes("他") && cleaned.includes("她");
  }).length;
  const longSents = sents.filter((s) => cnLen(s) >= 6);
  const seen = new Map<string, number>();
  for (const s of longSents) seen.set(s, (seen.get(s) ?? 0) + 1);
  const dup = [...seen.values()].filter((v) => v > 1).length;
  const near = new Map<string, number>();
  for (const s of longSents) {
    const k = s.replace(/[^\u4e00-\u9fa5]/g, "").slice(0, 12);
    if (k.length >= 8) near.set(k, (near.get(k) ?? 0) + 1);
  }
  const nearDup = [...near.values()].reduce((acc, v) => acc + (v > 1 ? v - 1 : 0), 0);
  const first2 = paras.map((p) => p.slice(0, 2));
  let opener = 0;
  for (let i = 1; i < first2.length; i += 1) if (first2[i] === first2[i - 1]) opener += 1;
  const lowerScan = scan.toLowerCase();
  const leakHits = IDENTITY_LEAK.map((w): [string, number] => [
    w,
    countStr(lowerScan, w.toLowerCase()),
  ]).filter(([, c]) => c > 0);
  const contextMatches = scan.match(IDENTITY_LEAK_CONTEXT_RE) ?? [];
  const filteredCtx = contextMatches.filter(
    (m) => !IDENTITY_LEAK.some((w) => m.toLowerCase().includes(w.toLowerCase())),
  );
  if (filteredCtx.length > 0) leakHits.push([filteredCtx[0], filteredCtx.length]);
  const leak = leakHits.reduce((s, [, c]) => s + c, 0);
  const buzz = BUZZ_WORDS.reduce((s, w) => s + countStr(scan, w), 0);
  const openTpl = countMatches(scan, OPEN_TPL);
  const emptyEnd = countMatches(scan, EMPTY_END);
  const ladder = countMatches(text, "不仅[^。，\\n]{2,20}，而且");
  const seesaw = countMatches(text, "一方面[\\s\\S]{0,40}另一方面");
  const nAlong = countStr(scan, "随着");
  const along = Math.min(ALONG_CAP, nAlong * ALONG_PEN);
  const plenRaw = paras.map((p) => p.length).filter((n) => n > 12);
  let uniformPen = 0;
  if (plenRaw.length >= 3) {
    const pmean = plenRaw.reduce((a, b) => a + b, 0) / plenRaw.length;
    const pcv = pmean
      ? Math.sqrt(plenRaw.reduce((s, x) => s + (x - pmean) ** 2, 0) / plenRaw.length) / pmean
      : 0;
    uniformPen = Math.max(0, Math.round((0.35 - Math.min(pcv, 0.35)) * 60));
  }
  const hookLen = paras[0]?.length ?? 0;
  const longPara = paras.filter((p) => p.length > 150).length;

  // 1. AI 味
  const traces = AI_WORDS.map((w): [string, number] => [w, countStr(scan, w)])
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);
  const hits = traces.reduce((s, [, c]) => s + c, 0);
  let parallel = 0;
  for (let i = 0; i < sents.length - 2; i += 1) {
    const a = sents[i].slice(0, 2);
    if (a && a === sents[i + 1].slice(0, 2) && a === sents[i + 2].slice(0, 2)) parallel += 1;
  }
  const listing = /(^|[。\n])(第[一二三四][，、]|一是|首先)/.test(text) ? 1 : 0;
  const markers =
    HUMAN_MARKERS.reduce((s, m) => s + countStr(text, m), 0) + countMatches(text, PARTICLE_RE);
  const t1Found: string[] = [];
  let t1Pen = 0;
  for (const [pat, label] of T1_PATTERNS) {
    const n = countMatches(text, pat);
    if (n > 0) {
      t1Found.push(`${label}×${n}`);
      t1Pen += n * 3;
    }
  }
  t1Pen = Math.min(12, t1Pen);
  const t2Found: string[] = [];
  let t2Pen = 0;
  for (const w of T2_WORDS) {
    const cluster = paras.filter((p) => countStr(p, w) >= 2).length;
    if (cluster > 0) {
      t2Found.push(`${w}×${cluster}段`);
      t2Pen += cluster * 4;
    }
  }
  const markersPer1k = markers / Math.max(0.3, chars / 1000);
  const oralStuffPen = Math.min(12, Math.round(Math.max(0, markersPer1k - 10) * 1.5));
  let ai =
    86 -
    hits * 7 -
    parallel * 9 -
    pronounMix * 3 -
    listing * 6 -
    t1Pen -
    t2Pen -
    oralStuffPen -
    (buzz * 4 + openTpl * 8 + emptyEnd * 7 + ladder * 3 + seesaw * 6 + uniformPen + along);
  if (hookLen > 100) ai -= 5;
  if (longPara) ai -= 5;
  ai += Math.min(14, variance * 1.1);
  ai = clamp(ai);

  // 2. 可读性（不奖励凑破折号/省略号，过度堆砌扣分）
  const plens = paras.map((p) => splitSents(p).length);
  const good = plens.filter((n) => n >= 1 && n <= 6).length / Math.max(1, plens.length);
  const breaths = countMatches(text, /—{1,2}|…{1,2}/g);
  const breathStuffPen = Math.min(8, Math.max(0, breaths - 8) * 2);
  const avgReadCredit =
    avg >= 16 && avg <= 32
      ? 22
      : avg > 32
        ? Math.max(-8, 22 - (avg - 32) * 2.5)
        : Math.max(4, 22 - (16 - avg) * 2);
  const rd = clamp(64 + avgReadCredit + good * 12 - breathStuffPen - opener * 5);

  // 3. 标题力
  const hookLine = paras[0] ? (splitSents(paras[0])[0] ?? "") : "";
  const effectiveTitle = micro ? hookLine : title;
  const hl = titleScore(effectiveTitle, micro, input.names ?? []);
  const titleTooLong = !micro && countTitleLength(title) > TITLE_MAX;

  // 4. 细节密度
  const digits = countMatches(text, "\\d+(?:\\.\\d+)?");
  const cnNums = countMatches(
    text,
    "[一两二三四五六七八九十百千万亿]+(?=[块元趟次年月天岁张条])|[三四五六七八九]十[几多]?",
  );
  const quotes = countMatches(text, "“[^”\\n]{1,200}”");
  const per1k = (digits + cnNums) / Math.max(0.3, chars / 1000);
  const denseParas = paras.filter((p) => countMatches(p, NUM_RE) >= 4).length;
  const billPer1k = countMatches(text, BILL_RE) / Math.max(0.3, chars / 1000);
  const billPen = Math.round(
    Math.min(18, Math.max(0, per1k - 15) * 1.2) +
      Math.min(12, Math.max(0, denseParas - 2) * 4) +
      Math.min(12, Math.max(0, billPer1k - 4) * 3),
  );
  const nNumbers = digits + cnNums;
  const nConvert = countMatches(text, CONVERT_RE);
  let budget: Record<string, unknown> | null = null;
  let driverPen = 0;
  if (input.driver && Object.hasOwn(DRIVERS, input.driver)) {
    const b = DRIVERS[input.driver];
    const nMax = mode === "long" ? Math.round(b.numbers * LONG_BUDGET_SCALE) : b.numbers;
    const overN = Math.max(0, nNumbers - nMax);
    const overC = Math.max(0, nConvert - b.convert);
    const overD = Math.max(0, denseParas - b.dense);
    driverPen = Math.min(12, overN * 3) + overC * 4 + overD * 3;
    budget = {
      driver: input.driver,
      numbers: nNumbers,
      numbers_max: nMax,
      convert: nConvert,
      convert_max: b.convert,
      dense_paras: denseParas,
      dense_max: b.dense,
      penalty: driverPen,
    };
  }
  let numCredit = Math.min(24, per1k * 3.5);
  if (input.driver && LOW_NUMBER_DRIVER_SET.has(input.driver)) {
    numCredit = Math.max(numCredit, NUMBER_CREDIT_FLOOR);
  }
  const quoteCredit = micro
    ? Math.min(20, quotes * 5)
    : Math.min(20, (quotes / Math.max(0.8, chars / 1500)) * 5);
  const dt = clamp(50 + numCredit + quoteCredit - billPen - driverPen - dup * 9 - nearDup * 5);

  // 5. 结构
  const lastSents = paras.length ? splitSents(paras[paras.length - 1]).length : 9;
  const hasInteract = INTERACT_RE.test(text);
  let st = micro
    ? 40 +
      Math.min(12, images * 4) +
      (hasInteract ? 6 : 0) +
      (lastSents >= 1 && lastSents <= 3 ? 6 : 0) +
      (quotes >= 1 ? 4 : 0) +
      (paras.length >= 4 ? 14 : 0) +
      (chars >= 300 && chars <= 1000 ? 18 : chars >= 150 && chars <= 1500 ? 8 : -10)
    : STRUCTURE_BASE +
      Math.min(24, headings.length * 8) +
      Math.min(12, images * 3) +
      (hasInteract ? 6 : 0) +
      (lastSents >= 1 && lastSents <= 3 ? 6 : 0) +
      (quotes >= 3 ? 4 : 0) +
      (chars >= 1400 ? 14 : chars >= 1100 ? 12 : chars >= 900 ? 3 : -14);
  const endHasNum = paras.length > 0 && NUM_RE_COMPILED.test(paras[paras.length - 1]);
  if (endHasNum) st -= 4;
  st = clamp(st);

  // 6. 合规
  const complianceRes = evaluateCompliance({
    scan,
    title,
    paras,
    chars,
    mode,
    micro,
    story,
    extStart: input.extStart,
    hpos: input.hpos,
    hasInteract,
    unfilled,
    leak,
    leakHits,
    nearDup,
    dup,
    pronounMix,
    endHasNum,
    driver: input.driver,
    budget,
    driverPen,
    titleTooLong,
  });
  const cp = complianceRes.score;
  const risk = complianceRes.risk;
  const extInfo = complianceRes.extension;
  const extGate = complianceRes.extGate;
  const complianceGate = complianceRes.complianceGate;

  const hints: string[] = [];
  const usedSamples = SAMPLE_NAMES.filter((n) => scan.includes(n));
  if (usedSamples.length) {
    hints.push(
      `沿用了技能示例人名“${usedSamples.slice(0, 3).join("、")}”：同账号篇篇同名会撞脸，建议给本篇的人另起名字`,
    );
  }
  if (t1Found.length) hints.push(`句式信号只是线索，读着顺就留：${t1Found.join("、")}`);

  return buildQaReport({
    scores: { ai, read: rd, title: hl, detail: dt, structure: st, compliance: cp },
    title,
    effectiveTitle,
    headings,
    paras,
    text,
    images,
    chars,
    mode,
    line: input.line,
    driver: input.driver,
    micro,
    bold: input.bold,
    hits,
    traces,
    t1Found,
    t2Found,
    variance,
    markers,
    pronounMix,
    leak,
    buzz,
    openTpl,
    emptyEnd,
    nAlong,
    uniformPen,
    hookLen,
    longPara,
    avg,
    opener,
    breaths,
    titleTooLong,
    per1k,
    quotes,
    billPen,
    denseParas,
    billPer1k,
    driverPen,
    unfilled,
    risk,
    hints,
    extInfo,
    extGate,
    complianceGate,
    budget,
  });
}
