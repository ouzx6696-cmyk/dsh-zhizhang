import type { ChapterInspectIssue } from "./inspect-mechanical.js";
import type { BookPace } from "./pace.js";
import type { FlavorDisposition } from "./inspect-style.js";
import type { WritingProfile } from "./writing-profile.js";
import type { DiagnosticCode, DiagnosticTrack } from "./rules.js";
import { countHan } from "./rules.js";
import { detectLegacySoftHints } from "./inspect-mechanical.js";

export interface ChapterInspectMetrics {
  hanCount: number;
  dialogueHanCount: number;
  dialogueRatio: number;
  exclamationCount: number;
  exclamationPer1k: number;
  paragraphCount: number;
}

export interface DiagnosticHit {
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
  disposition?: FlavorDisposition;
}

export interface DualTrackDiagnostic extends DiagnosticHit {
  ruleVersion: string;
  severity: "review" | "hint" | "exempt";
  reason: string;
  quote: string;
  line: number;
  position?: number;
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
  exemptions: DualTrackDiagnostic[];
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
  writing?: WritingProfile;
  title?: string;
  pace?: BookPace;
  genre?: string;
  ignoreNames?: readonly string[];
  expectedPosition?: number;
}

function roundInspect(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export const DIALOGUE_SEGMENT_RE = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g;

/** 纯函数章节正文机械质检（汇总指标并附带完整双轨诊断报告 `dualTrack`）。 */
export function summarizeChapterInspect(
  body: string,
  opts: DualTrackInspectOptions,
  dualTrack: DualTrackInspectReport,
): ChapterInspectReport {
  const normalized = body.replace(/\r\n?/g, "\n");
  const dialogueSegments = body.match(DIALOGUE_SEGMENT_RE) ?? [];
  const dialogueHanCount = dialogueSegments.reduce((sum, seg) => sum + countHan(seg), 0);
  const dialogueRatio =
    dualTrack.hanCount > 0 ? roundInspect((dialogueHanCount / dualTrack.hanCount) * 100, 1) : 0;

  const exclamationCount = dualTrack.rhythm.exclCount;
  const exclamationPer1k = roundInspect(dualTrack.rhythm.exclPer1k, 1);
  const legacySoftHints = detectLegacySoftHints(normalized, {
    hanCount: dualTrack.hanCount,
    exclamationCount,
    exclamationPer1k,
    dialogueRatio,
    pace: opts.pace,
  });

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
    softHints: [...dualTrack.mechanicalHints, ...legacySoftHints],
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
