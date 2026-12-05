/**
 * 头条六维质检报告组装与硬闸裁决。
 */
import {
  DEFAULT_LINE,
  NUM_T,
  PASS_LINE,
  PASS_SCORE,
  RULES_VERSION,
  TITLE_MAX,
  WEIGHTS,
} from "./constants.js";
import { clamp, punctIssues } from "./qa-parse.js";
import { countTitleLength } from "./text-length.js";

export interface QaItem {
  key: string;
  score: number;
  status: "pass" | "warn" | "fail";
  note: string;
}

export interface QaReport {
  version: string;
  overall: number;
  passed: boolean;
  chars: number;
  mode: string;
  line: string;
  hard_gates: string[];
  extension: { start: string; main_chars: number; ext_chars: number; overlap: number } | null;
  budget: Record<string, unknown> | null;
  items: QaItem[];
  ai_traces: Array<[string, number]>;
  t1: string[];
  t2: string[];
  risk_flags: string[];
  hints: string[];
  verdict: string;
  title: string;
  title_len: number;
  homogeneity?: { samples: number; checks: Array<["warn" | "note", string]> };
  card_checks?: Array<["fail" | "warn", string]>;
}

export interface BuildQaReportInput {
  scores: Record<string, number>;
  title: string;
  effectiveTitle: string;
  headings: string[];
  paras: string[];
  text: string;
  images: number;
  chars: number;
  mode?: string;
  line?: string;
  driver?: string;
  micro: boolean;
  bold?: number;
  hits: number;
  traces: Array<[string, number]>;
  t1Found: string[];
  t2Found: string[];
  variance: number;
  markers: number;
  pronounMix: number;
  leak: number;
  buzz: number;
  openTpl: number;
  emptyEnd: number;
  nAlong: number;
  uniformPen: number;
  hookLen: number;
  longPara: number;
  avg: number;
  opener: number;
  breaths: number;
  titleTooLong: boolean;
  per1k: number;
  quotes: number;
  billPen: number;
  denseParas: number;
  billPer1k: number;
  driverPen: number;
  unfilled: string[];
  risk: string[];
  hints: string[];
  extInfo: { start: string; main_chars: number; ext_chars: number; overlap: number } | null;
  extGate: boolean;
  complianceGate?: boolean;
  budget: Record<string, unknown> | null;
}

export function buildQaReport(d: BuildQaReportInput): QaReport {
  const overall = clamp(Object.keys(WEIGHTS).reduce((acc, k) => acc + d.scores[k] * WEIGHTS[k], 0));
  const mk = (key: string, note: string): QaItem => {
    const score = d.scores[key];
    const passLine = PASS_LINE[key];
    const status = score >= passLine ? "pass" : score >= passLine - 10 ? "warn" : "fail";
    return { key, score, status, note };
  };

  const items: QaItem[] = [
    mk(
      "ai",
      `机器腔${d.hits}处（${
        d.traces
          .slice(0, 3)
          .map(([w]) => w)
          .join("、") || "零命中"
      }）` +
        (d.t1Found.length ? ` · 句式信号[${d.t1Found.slice(0, 3).join("、")}]` : "") +
        (d.t2Found.length ? ` · 聚集[${d.t2Found.slice(0, 3).join("、")}]` : "") +
        ` · 句长方差${d.variance.toFixed(1)} · 口语标记${d.markers}处` +
        (d.pronounMix ? ` · 人称错位${d.pronounMix}段` : "") +
        (d.leak ? ` · 身份泄漏${d.leak}处` : "") +
        (d.buzz ? ` · 黑话${d.buzz}处` : "") +
        (d.openTpl ? ` · 万能开头${d.openTpl}处` : "") +
        (d.emptyEnd ? ` · 空洞收尾${d.emptyEnd}处` : "") +
        (d.nAlong ? ` · 裸“随着”${d.nAlong}处(中性词,仅提示)` : "") +
        (d.uniformPen ? ` · 段长均匀(机器排版)${d.uniformPen}` : "") +
        (d.hookLen > 100 ? ` · 首段${d.hookLen}字` : "") +
        (d.longPara ? ` · 超长段${d.longPara}个` : ""),
    ),
    mk(
      "read",
      `平均句长${d.avg.toFixed(1)}字 · 段首重复${d.opener}处 · 破折号/省略号${d.breaths}处`,
    ),
    mk(
      "title",
      (d.micro
        ? `首句${countTitleLength(d.effectiveTitle)}字`
        : `${countTitleLength(d.effectiveTitle)}字`) +
        (new RegExp(NUM_T).test(d.effectiveTitle) ? "" : "，无数字（非必需）") +
        (d.titleTooLong ? `，超 ${TITLE_MAX} 字硬上限` : ""),
    ),
    mk(
      "detail",
      `每千字${d.per1k.toFixed(1)}个具体数值 · 直接引语${d.quotes}处` +
        (d.billPen
          ? ` · 账单味-${d.billPen}（数字堆段${d.denseParas}段 · 算账词每千字${d.billPer1k.toFixed(1)}）`
          : "") +
        (d.driverPen ? ` · ${d.driver}预算-${d.driverPen}` : "") +
        (d.unfilled.length ? ` · 占位符残留${d.unfilled.length}` : ""),
    ),
    mk(
      "structure",
      (d.micro ? `${d.paras.length}段 · ${d.images}图` : `${d.headings.length}个小节`) +
        ` · 全文${d.chars}字`,
    ),
    mk("compliance", d.risk.length ? d.risk.slice(0, 2).join("；") : "未命中违禁词与绝对化用语"),
  ];

  const risk = [...d.risk];
  const hints = [...d.hints];
  const titleNums = d.micro ? [] : [...d.title.matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
  const missingNums = titleNums.filter((n) => !d.text.includes(n));
  const first5 = d.paras.slice(0, 5).join("\n");
  const lateNums = titleNums.filter((n) => d.text.includes(n) && !first5.includes(n));
  if (missingNums.length) risk.push(`标题里的数字 ${missingNums.join("、")} 正文没有出现`);
  if (lateNums.length) {
    hints.push(`标题数字 ${lateNums.join("、")} 到第 5 段以后才出现，读者点进来要尽快接住`);
  }

  const punct = punctIssues([d.title, ...d.headings, ...d.paras]);
  if (d.bold) {
    punct.push([
      "Markdown 加粗",
      "头条编辑器不认 **，粘进去会原样露出；要强调就在编辑器里加粗",
      `${d.bold}处 **…**`,
    ]);
  }
  for (const [label, fix, sample] of punct.slice(0, 6)) {
    risk.push(`非规范标点·${label}：在“${sample}”处（${fix}）`);
  }

  const hardGates: string[] = [];
  if (punct.length) hardGates.push("非规范标点");
  if (missingNums.length) hardGates.push("标题数字正文没接住");
  if (d.unfilled.length) hardGates.push("未替换占位符");
  if (d.titleTooLong) hardGates.push(`标题超${TITLE_MAX}字`);
  if (d.leak) hardGates.push("AI身份泄漏");
  if (d.extGate) hardGates.push("延伸节重复主稿");
  if (d.complianceGate) hardGates.push("违规禁用/绝对化表述");

  const passed =
    overall >= PASS_SCORE && !items.some((i) => i.status === "fail") && hardGates.length === 0;
  const bad = items
    .filter((i) => i.status !== "pass")
    .map((i) => `${i.key}${i.score}分`)
    .join("；");
  const verdict = passed
    ? `综合${overall}分，过线，转人工验收。${d.hits ? `还有${d.hits}处机器腔，建议再顺一遍。` : ""}`
    : `综合${overall}分，打回。${hardGates.length ? `触发硬闸：${hardGates.join("、")}。` : ""}${bad ? `${bad}。` : ""}定向精修具体句子和节奏，不要只换词、不要堆数字凑分。`;

  return {
    version: RULES_VERSION,
    overall,
    passed,
    chars: d.chars,
    mode: d.mode ?? "auto",
    line: d.line ?? (d.driver === "故事型" ? "故事线" : DEFAULT_LINE),
    hard_gates: hardGates,
    extension: d.extInfo,
    budget: d.budget,
    items,
    ai_traces: d.traces.slice(0, 8),
    t1: d.t1Found,
    t2: d.t2Found,
    risk_flags: risk,
    hints,
    verdict,
    title: d.effectiveTitle,
    title_len: countTitleLength(d.effectiveTitle),
  };
}
