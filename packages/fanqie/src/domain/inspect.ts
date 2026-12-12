/**
 * 番茄长篇双轨确定性机械与卫生/生命力审计（浏览器安全、零 node:* 依赖）：
 * - 机械硬伤与格式复核线索（委托 inspect-mechanical.ts）；
 * - 轨 1（[卫生/...] 8 码，可阻断、每章一轮微创手术）；
 * - 轨 2（[生命力/...] 8 码，非阻断、仅入幕末漂移复盘）；
 * - 18 项 rhythm 指标、纯汉字与番茄双口径计字，兼容 “”/「」/『』/" 与 【...】 UI 交互行。
 */
import type { BookPace } from "./pace.js";
import {
  detectLegacySoftHints,
  detectMechanicalIssues,
  type ChapterInspectIssue,
} from "./inspect-mechanical.js";
import {
  AI_NAMES_RE,
  AI_TONE_RE,
  DASH_RE,
  DIAGNOSTIC_META,
  EXCL_RE,
  FIRST_ORDER_RE,
  FOURTH_WALL_RE,
  HYGIENE_AI_TONE_PER_1K,
  HYGIENE_BRICK_AVG_FAST,
  HYGIENE_BRICK_AVG_WIDE,
  HYGIENE_BRICK_GE80_PCT,
  HYGIENE_BRICK_GT100_PCT,
  HYGIENE_FIRST_ORDER_MIN,
  HYGIENE_PAIRED_DASH_MIN,
  HYGIENE_SECOND_ORDER_PER_1K,
  HYGIENE_SYMMETRIC_MIN,
  MODAL_COLLOQ_RE,
  NON_STORY_TITLE_RE,
  PAIRED_DASH_RE,
  SECOND_ORDER_RE,
  SECOND_ORDER_WEIGHTS,
  SEMI_CLASSICAL_RE,
  STRUCT_COLLOQ_RE,
  SYMMETRIC_CLICHE_RE,
  UI_INTERACTION_RE,
  VITALITY_AVG_PARA_FAST,
  VITALITY_AVG_PARA_WIDE,
  VITALITY_DASH_MIN_COUNT,
  VITALITY_DASH_PER_1K,
  VITALITY_DIALOGUE_MIN,
  VITALITY_EXCL_MIN_COUNT,
  VITALITY_EXCL_PER_1K,
  VITALITY_MODAL_MIN,
  VITALITY_STRUCT_MIN,
  VITALITY_WIDE_GE80_AVG_MIN,
  VITALITY_WIDE_GE80_PCT,
  countHan,
  countHanAndFanqie,
  isIgnoredAiName,
  isLuchenIdiomHit,
  isSeparatorOrSceneBreak,
  isWideParagraphMode,
  semiClassicalLimit,
  type DiagnosticCode,
  type DiagnosticTrack,
} from "./rules.js";

export type { ChapterInspectIssue };

export interface ChapterInspectMetrics {
  hanCount: number;
  dialogueHanCount: number;
  dialogueRatio: number;
  exclamationCount: number;
  exclamationPer1k: number;
  paragraphCount: number;
}

export interface DualTrackDiagnostic {
  code: DiagnosticCode;
  track: DiagnosticTrack;
  label: string;
  message: string;
  line?: number;
  lines?: number[];
  match?: string;
  matches?: string[];
  value?: number;
  threshold?: number;
  fixHint: string;
}

export interface RhythmMetrics {
  paraCount: number;
  avgParaHan: number;
  le40ParaPct: number;
  ultraLongParaPct: number;
  gt100ParaPct: number;
  dialogueParaPct: number;
  uiParaPct: number;
  interactiveParaPct: number;
  structColloqPer1k: number;
  modalColloqPer1k: number;
  semiClassicalPer10k: number;
  secondOrderCount: number;
  secondOrderPer1k: number;
  aiTonePer1k: number;
  pairedDashCount: number;
  dashPer1k: number;
  exclCount: number;
  exclPer1k: number;
}

export interface DualTrackInspectReport {
  passed: boolean;
  hygienePassed: boolean;
  hanCount: number;
  fanqieCount: number;
  hardIssues: ChapterInspectIssue[];
  mechanicalHints: ChapterInspectIssue[];
  track1: DualTrackDiagnostic[];
  track2: DualTrackDiagnostic[];
  rhythm: RhythmMetrics;
  firstOrderMatches: string[];
}

export interface ChapterInspectReport {
  passed: boolean;
  metrics: ChapterInspectMetrics;
  hardIssues: ChapterInspectIssue[];
  softHints: ChapterInspectIssue[];
  dualTrack?: DualTrackInspectReport;
}

export interface DualTrackInspectOptions {
  title?: string;
  pace?: BookPace;
  genre?: string;
  ignoreNames?: readonly string[];
  expectedPosition?: number;
}

const DIALOGUE_SEGMENT_RE = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g;
const DLG_OPEN_QUOTES = ["“", "「", "『", '"'] as const;

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function makeDiag(
  code: DiagnosticCode,
  message: string,
  extra: Omit<DualTrackDiagnostic, "code" | "track" | "label" | "message" | "fixHint"> = {},
): DualTrackDiagnostic {
  const meta = DIAGNOSTIC_META[code];
  return { code, track: meta.track, label: meta.label, message, fixHint: meta.fixHint, ...extra };
}

function findAllMatches(re: RegExp, text: string): Array<{ match: string; index: number }> {
  const out: Array<{ match: string; index: number }> = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ match: m[0], index: m.index });
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return out;
}

/** 完整 v5.6.0 双轨审计：输出机械硬伤、轨 1 [卫生/...] 8 码、轨 2 [生命力/...] 8 码与 18 项 rhythm 指标。 */
export function inspectChapterDualTrack(
  body: string,
  opts: DualTrackInspectOptions = {},
): DualTrackInspectReport {
  const normalized = body.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const title = (opts.title ?? "").trim();
  const pace = opts.pace ?? "fast";
  const genre = (opts.genre ?? "").trim();
  const ignored = new Set((opts.ignoreNames ?? []).map((n) => n.trim()).filter(Boolean));
  const isNonStory = Boolean(title && NON_STORY_TITLE_RE.test(title));

  const { hardIssues, mechanicalHints } = detectMechanicalIssues(normalized, lines);
  const { han: hanCount, fanqie: fanqieCount } = countHanAndFanqie(normalized);

  const track1: DualTrackDiagnostic[] = [];
  const track2: DualTrackDiagnostic[] = [];
  const foHits: Array<{ line: number; match: string }> = [];
  const aiToneHits: Array<{ line: number; match: string }> = [];
  const symHits: Array<{ line: number; match: string }> = [];
  const sec2Counts = new Map<string, number>();
  const sec2Lines: number[] = [];
  const paraHans: number[] = [];

  if (title) {
    for (const hit of findAllMatches(FIRST_ORDER_RE, title))
      foHits.push({ line: 0, match: hit.match });
    for (const hit of findAllMatches(AI_NAMES_RE, title)) {
      if (!isIgnoredAiName(hit.match, ignored) && !isLuchenIdiomHit(title, hit.index, hit.match)) {
        track1.push(
          makeDiag("ai_collapsed_name", `章题命中 AI 坍缩名「${hit.match}」`, {
            line: 0,
            match: hit.match,
          }),
        );
      }
    }
    if (!isNonStory) {
      for (const hit of findAllMatches(FOURTH_WALL_RE, title)) {
        const mText = hit.match.trim();
        track1.push(
          makeDiag("fourth_wall", `章题疑似破第四面墙「${mText}」`, { line: 0, match: mText }),
        );
      }
    }
  }

  let dialogueLines = 0;
  let uiLines = 0;
  let interactiveLines = 0;
  const proseLines: string[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;
    const stripped = line.trim();
    if (!stripped || isSeparatorOrSceneBreak(stripped)) continue;
    proseLines.push(line);

    const pHan = countHan(stripped);
    if (pHan > 0) paraHans.push(pHan);
    const hasDlgQ = DLG_OPEN_QUOTES.some((q) => stripped.includes(q));
    const hasUiBox =
      stripped.includes("【") && stripped.includes("】") && UI_INTERACTION_RE.test(stripped);
    if (hasDlgQ) dialogueLines += 1;
    if (hasUiBox) uiLines += 1;
    if (hasDlgQ || hasUiBox) interactiveLines += 1;

    for (const hit of findAllMatches(FIRST_ORDER_RE, line))
      foHits.push({ line: lineNo, match: hit.match });
    for (const hit of findAllMatches(AI_TONE_RE, line))
      aiToneHits.push({ line: lineNo, match: hit.match });
    for (const hit of findAllMatches(SECOND_ORDER_RE, line)) {
      sec2Counts.set(hit.match, (sec2Counts.get(hit.match) ?? 0) + 1);
      sec2Lines.push(lineNo);
    }
    for (const hit of findAllMatches(SYMMETRIC_CLICHE_RE, line))
      symHits.push({ line: lineNo, match: hit.match });
    for (const hit of findAllMatches(AI_NAMES_RE, line)) {
      if (!isIgnoredAiName(hit.match, ignored) && !isLuchenIdiomHit(line, hit.index, hit.match)) {
        track1.push(
          makeDiag("ai_collapsed_name", `第${lineNo}行命中 AI 坍缩名「${hit.match}」`, {
            line: lineNo,
            match: hit.match,
          }),
        );
      }
    }
    if (!isNonStory) {
      for (const hit of findAllMatches(FOURTH_WALL_RE, line)) {
        const mText = hit.match.trim();
        track1.push(
          makeDiag("fourth_wall", `第${lineNo}行正文疑似破第四面墙「${mText}」`, {
            line: lineNo,
            match: mText,
          }),
        );
      }
    }
  }

  if (foHits.length >= HYGIENE_FIRST_ORDER_MIN) {
    for (const hit of foHits) {
      const prefix = hit.line === 0 ? "章题" : `第${hit.line}行`;
      track1.push(
        makeDiag("first_order_cliche", `${prefix}命中一阶套话「${hit.match}」`, {
          line: hit.line,
          match: hit.match,
        }),
      );
    }
  }
  if (symHits.length >= HYGIENE_SYMMETRIC_MIN) {
    for (const hit of symHits) {
      track1.push(
        makeDiag("symmetric_cliche", `第${hit.line}行命中对称解释句「${hit.match}」`, {
          line: hit.line,
          match: hit.match,
        }),
      );
    }
  }

  const paraCount = paraHans.length;
  const totBodyHan = paraHans.reduce((sum, h) => sum + h, 0);
  let sec2Total = 0;
  let sec2Weighted = 0;
  for (const [word, count] of sec2Counts) {
    sec2Total += count;
    sec2Weighted += (SECOND_ORDER_WEIGHTS[word] ?? 1.0) * count;
  }
  const sec2Per1k = totBodyHan > 0 ? roundTo((sec2Weighted * 1000) / totBodyHan, 2) : 0;
  const toneTotal = foHits.length + aiToneHits.length;
  const aiTonePer1k = totBodyHan > 0 ? roundTo((toneTotal * 1000) / totBodyHan, 2) : 0;

  if (totBodyHan > 0 && sec2Per1k >= HYGIENE_SECOND_ORDER_PER_1K && sec2Weighted >= 2.0) {
    const topEntries = [...sec2Counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const uniqLines = [...new Set(sec2Lines)].sort((a, b) => a - b);
    track1.push(
      makeDiag(
        "second_order_density",
        `二阶词密度偏高（${sec2Per1k}/千字，共 ${sec2Total} 次：${topEntries.map(([w, c]) => `${w}×${c}`).join("、")}；行 ${uniqLines.slice(0, 6).join(",")}）`,
        {
          line: uniqLines[0] ?? 0,
          lines: uniqLines.slice(0, 20),
          matches: topEntries.map(([w]) => w),
          value: sec2Per1k,
          threshold: HYGIENE_SECOND_ORDER_PER_1K,
        },
      ),
    );
  }
  if (totBodyHan > 0 && aiTonePer1k >= HYGIENE_AI_TONE_PER_1K && toneTotal >= 2) {
    const combined = [...foHits, ...aiToneHits];
    const hitLines = [...new Set(combined.map((h) => h.line))].sort((a, b) => a - b);
    const sampleMatches = [...new Set(combined.map((h) => h.match))].slice(0, 6);
    track1.push(
      makeDiag(
        "ai_tone_density",
        `AI 腔调词偏密（${aiTonePer1k}/千字，共 ${toneTotal} 处：${sampleMatches.join("、")}）`,
        {
          line: hitLines[0] ?? 0,
          lines: hitLines.slice(0, 20),
          matches: sampleMatches,
          value: aiTonePer1k,
          threshold: HYGIENE_AI_TONE_PER_1K,
        },
      ),
    );
  }

  const avgParaHan = paraCount > 0 ? roundTo(totBodyHan / paraCount, 1) : 0;
  const le40ParaPct =
    paraCount > 0 ? roundTo((paraHans.filter((h) => h <= 40).length * 100) / paraCount, 1) : 0;
  const ultraLongParaPct =
    paraCount > 0 ? roundTo((paraHans.filter((h) => h >= 80).length * 100) / paraCount, 1) : 0;
  const gt100ParaPct =
    paraCount > 0 ? roundTo((paraHans.filter((h) => h > 100).length * 100) / paraCount, 1) : 0;
  const dialogueParaPct = paraCount > 0 ? roundTo((dialogueLines * 100) / paraCount, 1) : 0;
  const uiParaPct = paraCount > 0 ? roundTo((uiLines * 100) / paraCount, 1) : 0;
  const interactiveParaPct = paraCount > 0 ? roundTo((interactiveLines * 100) / paraCount, 1) : 0;

  const proseNoDividers = proseLines.join("\n");
  const pairedDashCount = (proseNoDividers.match(PAIRED_DASH_RE) ?? []).length;
  const dashCount = (proseNoDividers.match(DASH_RE) ?? []).length;
  const dashPer1k = totBodyHan > 0 ? roundTo((dashCount * 1000) / totBodyHan, 2) : 0;
  const exclCount = (proseNoDividers.match(EXCL_RE) ?? []).length;
  const exclPer1k = totBodyHan > 0 ? roundTo((exclCount * 1000) / totBodyHan, 2) : 0;
  const structColloqPer1k =
    totBodyHan > 0
      ? roundTo(((normalized.match(STRUCT_COLLOQ_RE) ?? []).length * 1000) / totBodyHan, 1)
      : 0;
  const modalColloqPer1k =
    totBodyHan > 0
      ? roundTo(((normalized.match(MODAL_COLLOQ_RE) ?? []).length * 1000) / totBodyHan, 2)
      : 0;
  const narrationOnly = normalized.replace(DIALOGUE_SEGMENT_RE, "");
  const semiClassicalPer10k =
    totBodyHan > 0
      ? roundTo(((narrationOnly.match(SEMI_CLASSICAL_RE) ?? []).length * 10000) / totBodyHan, 1)
      : 0;

  const isWide = isWideParagraphMode(pace, genre);
  const brickAvgCap = isWide ? HYGIENE_BRICK_AVG_WIDE : HYGIENE_BRICK_AVG_FAST;
  const brickTriggered =
    totBodyHan >= 400 &&
    paraCount >= 3 &&
    (avgParaHan > brickAvgCap ||
      gt100ParaPct > HYGIENE_BRICK_GT100_PCT ||
      ultraLongParaPct > HYGIENE_BRICK_GE80_PCT);
  if (brickTriggered) {
    track1.push(
      makeDiag(
        "para_brick_wall",
        `极端砖块预警（段均 ${avgParaHan} 字，>100字占 ${gt100ParaPct}%，≥80字占 ${ultraLongParaPct}%）`,
        {
          line: 0,
          value: avgParaHan,
          threshold: brickAvgCap,
        },
      ),
    );
  }
  if (pairedDashCount >= HYGIENE_PAIRED_DASH_MIN) {
    track1.push(
      makeDiag(
        "dash_dense",
        `成对夹注破折号偏密（本章 ${pairedDashCount} 对；正常对话打断与音效不限）`,
        {
          line: 0,
          value: pairedDashCount,
          threshold: HYGIENE_PAIRED_DASH_MIN,
        },
      ),
    );
  }

  const semiCap = semiClassicalLimit(genre);
  if (totBodyHan >= 800) {
    const avgParaWarn = isWide ? VITALITY_AVG_PARA_WIDE : VITALITY_AVG_PARA_FAST;
    if (paraCount >= 3 && !brickTriggered) {
      if (avgParaHan > avgParaWarn) {
        track2.push(
          makeDiag(
            "para_thick",
            `段均偏厚（${avgParaHan} 字，告警线 ${Math.round(avgParaWarn)}）`,
            { value: avgParaHan, threshold: avgParaWarn },
          ),
        );
      } else if (
        isWide &&
        avgParaHan > VITALITY_WIDE_GE80_AVG_MIN &&
        ultraLongParaPct > VITALITY_WIDE_GE80_PCT
      ) {
        track2.push(
          makeDiag(
            "para_thick",
            `宽档长段偏密（段均 ${avgParaHan} 字且 ≥80字占 ${ultraLongParaPct}%，告警线 >${Math.round(VITALITY_WIDE_GE80_AVG_MIN)}字且>${Math.round(VITALITY_WIDE_GE80_PCT)}%）`,
            { value: ultraLongParaPct, threshold: VITALITY_WIDE_GE80_PCT },
          ),
        );
      }
    }
    if (structColloqPer1k < VITALITY_STRUCT_MIN) {
      track2.push(
        makeDiag(
          "colloq_dehydration",
          `口语结构偏干（的/了/着 ${structColloqPer1k}/千字，告警线 ${Math.round(VITALITY_STRUCT_MIN)}）`,
          { value: structColloqPer1k, threshold: VITALITY_STRUCT_MIN },
        ),
      );
    }
    if (VITALITY_MODAL_MIN > 0 && modalColloqPer1k < VITALITY_MODAL_MIN) {
      track2.push(
        makeDiag(
          "modal_flat",
          `活人口气偏平（语气词 ${modalColloqPer1k}/千字，告警线 ${VITALITY_MODAL_MIN}）`,
          { value: modalColloqPer1k, threshold: VITALITY_MODAL_MIN },
        ),
      );
    }
    if (semiClassicalPer10k > semiCap) {
      track2.push(
        makeDiag(
          "semi_classical_hardening",
          `非对话半文言压词偏高（${semiClassicalPer10k}/万字，当前题材告警线 ${Math.round(semiCap)}）`,
          { value: semiClassicalPer10k, threshold: semiCap },
        ),
      );
    }
    if (paraCount >= 10 && interactiveParaPct < VITALITY_DIALOGUE_MIN) {
      track2.push(
        makeDiag(
          "low_dialogue_share",
          `对话/交互段偏少（${interactiveParaPct}%，告警线 ${Math.round(VITALITY_DIALOGUE_MIN)}%）`,
          { value: interactiveParaPct, threshold: VITALITY_DIALOGUE_MIN },
        ),
      );
    }
    if (dashPer1k > VITALITY_DASH_PER_1K && dashCount >= VITALITY_DASH_MIN_COUNT) {
      track2.push(
        makeDiag(
          "dash_overuse",
          `破折号偏密（${dashPer1k}/千字，共 ${dashCount} 处；告警线 ${VITALITY_DASH_PER_1K}/千）`,
          { value: dashPer1k, threshold: VITALITY_DASH_PER_1K },
        ),
      );
    }
    if (exclPer1k > VITALITY_EXCL_PER_1K && exclCount >= VITALITY_EXCL_MIN_COUNT) {
      track2.push(
        makeDiag(
          "excl_overuse",
          `感叹号过密（${exclPer1k}/千字，共 ${exclCount} 处；告警线 ${Math.round(VITALITY_EXCL_PER_1K)}/千）`,
          { value: exclPer1k, threshold: VITALITY_EXCL_PER_1K },
        ),
      );
    }
  }

  const rhythm: RhythmMetrics = {
    paraCount,
    avgParaHan,
    le40ParaPct,
    ultraLongParaPct,
    gt100ParaPct,
    dialogueParaPct,
    uiParaPct,
    interactiveParaPct,
    structColloqPer1k,
    modalColloqPer1k,
    semiClassicalPer10k,
    secondOrderCount: sec2Total,
    secondOrderPer1k: sec2Per1k,
    aiTonePer1k,
    pairedDashCount,
    dashPer1k,
    exclCount,
    exclPer1k,
  };

  return {
    passed: hardIssues.length === 0,
    hygienePassed: track1.length === 0,
    hanCount,
    fanqieCount,
    hardIssues,
    mechanicalHints,
    track1,
    track2,
    rhythm,
    firstOrderMatches: [...new Set(foHits.map((h) => h.match))].sort(),
  };
}

/** 纯函数章节正文机械质检（向后兼容入口 + 附带 v5.6.0 双轨诊断报告 `dualTrack`）。 */
export function inspectChapterText(
  body: string,
  opts: DualTrackInspectOptions = {},
): ChapterInspectReport {
  const normalized = body.replace(/\r\n?/g, "\n");
  const dualTrack = inspectChapterDualTrack(normalized, opts);
  const dialogueSegments = normalized.match(DIALOGUE_SEGMENT_RE) ?? [];
  const dialogueHanCount = dialogueSegments.reduce((sum, seg) => sum + countHan(seg), 0);
  const dialogueRatio =
    dualTrack.hanCount > 0 ? roundTo((dialogueHanCount / dualTrack.hanCount) * 100, 1) : 0;

  const exclamationCount = dualTrack.rhythm.exclCount;
  const exclamationPer1k = roundTo(dualTrack.rhythm.exclPer1k, 1);

  return {
    passed: dualTrack.passed,
    metrics: {
      hanCount: dualTrack.hanCount,
      dialogueHanCount,
      dialogueRatio,
      exclamationCount,
      exclamationPer1k,
      paragraphCount: dualTrack.rhythm.paraCount,
    },
    hardIssues: dualTrack.hardIssues,
    softHints: [
      ...dualTrack.mechanicalHints,
      ...detectLegacySoftHints(normalized, {
        hanCount: dualTrack.hanCount,
        exclamationCount,
        exclamationPer1k,
        dialogueRatio,
        pace: opts.pace,
      }),
    ],
    dualTrack,
  };
}

/** 将机械质检与双轨结果格式化为审读阶段参考线索，明确禁止机械全局替换。 */
export function formatInspectHintsForReview(report: ChapterInspectReport): string {
  const dt = report.dualTrack;
  const track1 = dt?.track1 ?? [];
  const track2 = dt?.track2 ?? [];
  if (
    report.hardIssues.length === 0 &&
    report.softHints.length === 0 &&
    track1.length === 0 &&
    track2.length === 0
  ) {
    return "";
  }
  const lines: string[] = [
    `【双轨机械质检】汉字 ${report.metrics.hanCount}（番茄约 ${dt?.fanqieCount ?? report.metrics.hanCount}）· 段均 ${dt?.rhythm.avgParaHan ?? 0} 字 · 对话段 ${dt?.rhythm.dialogueParaPct ?? report.metrics.dialogueRatio}% · 的了着 ${dt?.rhythm.structColloqPer1k ?? 0}/千`,
  ];
  for (const issue of report.hardIssues) {
    lines.push(
      `- [硬伤] ${issue.label}：${issue.detail}${issue.sample ? `（片段：${issue.sample}）` : ""}`,
    );
  }
  for (const d of track1) lines.push(`- [卫生/${d.code}] ${d.message}`);
  for (const d of track2) lines.push(`- [生命力/${d.code}] ${d.message}`);
  for (const hint of report.softHints) {
    lines.push(
      `- [复核线索] ${hint.label}：${hint.detail}${hint.sample ? `（片段：${hint.sample}）` : ""}`,
    );
  }
  lines.push(
    "说明：仅 [卫生/...] 轨 1 码触发每章一轮微创审改；[生命力/...] 轨 2 码仅入幕末复盘，严禁做全局正则盲替。",
  );
  return lines.join("\n");
}
