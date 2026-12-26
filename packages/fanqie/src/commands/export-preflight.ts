import { AppError } from "@zhizhang/core/errors";
import { stripExportMarkers } from "../domain/export-text.js";
import type { ChapterDocument } from "../domain/chapter.js";
import { inspectChapterText } from "../domain/inspect.js";
import { VOICE_BASELINE_MIN_CHAPTERS } from "../domain/rules.js";
import {
  computeDriftTrend,
  computeVoiceBaseline,
  detectSeamHomogeneity,
  type DriftTrendReport,
  type SeamHomogeneityAlert,
  type VoiceBaselineCard,
} from "../domain/voice-baseline.js";
import { resolveWorkPace } from "../context/pace-resolve.js";
import { readWorkMeta } from "../storage/work.js";
import type { ChapterRowView } from "../view/snapshot.js";
import { listChapters, readChapter } from "./chapter.js";
import { readWorkPlan } from "./plan.js";

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const CN_UNITS = ["", "十", "百", "千"] as const;

export interface ExportPreflightIssue {
  chapterId?: string;
  position?: number;
  severity: "error" | "warn";
  code: string;
  detail: string;
}

export interface ExportPreflightReport {
  ok: boolean;
  chapterCount: number;
  missingPositions: number[];
  emptyChapterIds: string[];
  residueChapterIds: string[];
  hygieneFlaggedIds?: string[];
  voiceBaseline?: VoiceBaselineCard | null;
  driftTrend?: DriftTrendReport | null;
  seamHints?: SeamHomogeneityAlert[];
  issues: ExportPreflightIssue[];
}

/** 将正整数（1–9999）转为中文数字章号，超范围回落阿拉伯数字。 */
export function toChineseChapterNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 9999) return String(n);
  const digits = String(n);
  const len = digits.length;
  let out = "";
  let zeroPending = false;
  for (let i = 0; i < len; i++) {
    const d = Number(digits[i]);
    const unitIdx = len - 1 - i;
    if (d === 0) {
      zeroPending = true;
      continue;
    }
    if (zeroPending) {
      out += "零";
      zeroPending = false;
    }
    if (!(d === 1 && unitIdx === 1 && i === 0)) {
      out += CN_DIGITS[d];
    }
    out += CN_UNITS[unitIdx];
  }
  return out || String(n);
}

export interface InternalPreflightBundle {
  report: ExportPreflightReport;
  rows: ChapterRowView[];
  docs: Map<string, ChapterDocument>;
}

const EXPORT_READ_BATCH = 32;

export async function loadChaptersBatch(
  workPath: string,
  rows: readonly ChapterRowView[],
): Promise<Map<string, ChapterDocument>> {
  const docs = new Map<string, ChapterDocument>();
  for (let i = 0; i < rows.length; i += EXPORT_READ_BATCH) {
    const batch = rows.slice(i, i + EXPORT_READ_BATCH);
    const loaded = await Promise.all(
      batch.map(async (row) => {
        const doc = await readChapter(workPath, row.id);
        if (
          doc.meta.id !== row.id ||
          doc.meta.status !== row.status ||
          doc.meta.revision !== row.revision
        ) {
          throw new AppError("storage.conflict", row.id + " 与章节索引版本不一致，请刷新再导出。");
        }
        return [row.id, doc] as const;
      }),
    );
    for (const [id, doc] of loaded) {
      docs.set(id, doc);
    }
  }
  return docs;
}

/** 导出前机械预检（同时返回已读章节，供严格导出复用免重复读盘）。 */
export async function preflightBookExportInternal(
  workPath: string,
  opts: { finalOnly?: boolean; onlyFinal?: boolean; strictHygiene?: boolean } = {},
): Promise<InternalPreflightBundle> {
  const [rows, pace, plan, meta] = await Promise.all([
    listChapters(workPath),
    resolveWorkPace(workPath).catch(() => undefined),
    readWorkPlan(workPath).catch(() => undefined),
    readWorkMeta(workPath).catch(() => undefined),
  ]);
  const genre = plan?.card?.genre ?? "";
  const finalOnly = opts.finalOnly ?? opts.onlyFinal ?? false;
  const targetRows = (finalOnly ? rows.filter((r) => r.status === "final") : rows).sort(
    (a, b) => a.position - b.position || a.id.localeCompare(b.id),
  );

  const issues: ExportPreflightIssue[] = [];
  const missingPositions: number[] = [];
  const emptyChapterIds: string[] = [];
  const residueChapterIds: string[] = [];
  const hygieneFlaggedIds: string[] = [];
  const docs = new Map<string, ChapterDocument>();

  if (targetRows.length === 0) {
    issues.push({
      severity: "error",
      code: "no_chapters",
      detail: finalOnly ? "当前没有已定稿章节可导出" : "当前没有章节可导出",
    });
    return {
      report: {
        ok: false,
        chapterCount: 0,
        missingPositions,
        emptyChapterIds,
        residueChapterIds,
        issues,
      },
      rows,
      docs,
    };
  }

  const posCount = new Map<number, string[]>();
  for (const row of targetRows) {
    if (row.position <= 0) continue;
    const list = posCount.get(row.position) ?? [];
    list.push(row.id);
    posCount.set(row.position, list);
  }
  for (const [pos, ids] of posCount) {
    if (ids.length > 1) {
      issues.push({
        position: pos,
        severity: "error",
        code: "duplicate_position",
        detail: `第 ${pos} 章存在重复序号文件：${ids.join("、")}`,
      });
    }
  }
  // A mistyped serial number must not allocate one issue per missing chapter indefinitely.
  let maxPos = 0;
  for (const pos of posCount.keys()) maxPos = Math.max(maxPos, pos);
  for (let pos = 1; pos <= maxPos; pos++) {
    if (!posCount.has(pos)) {
      if (missingPositions.length === 1000) {
        issues.push({
          severity: "error",
          code: "missing_chapter",
          detail: "缺章超过 1000 处，仅列出前 1000 处，请核对章号。",
        });
        break;
      }
      missingPositions.push(pos);
      issues.push({
        position: pos,
        severity: "error",
        code: "missing_chapter",
        detail: `缺少第 ${pos} 章`,
      });
    }
  }

  const loaded = await loadChaptersBatch(workPath, targetRows);
  const seamTargets: Array<{ chapterId: string; position: number; body: string }> = [];
  const driftRows = [];
  const nonZeroBodies: string[] = [];

  for (const row of targetRows) {
    const doc = loaded.get(row.id);
    if (!doc) throw new AppError("storage.conflict", row.id + " 在检查时缺失。");
    docs.set(row.id, doc);
    if (doc.approvalChanged)
      issues.push({
        chapterId: row.id,
        position: row.position,
        severity: "error",
        code: "approval_changed",
        detail: row.id + " 审定后发生改动或缺少可验证的版本。请核对正文，重开后重新审读并定稿。",
      });
    const inspected = inspectChapterText(doc.body, {
      title: doc.meta.title || row.title,
      pace,
      genre,
      expectedPosition: row.position,
      writing: meta?.writing,
    });
    const dual = inspected.dualTrack;
    if (row.position > 0 && doc.body.trim()) {
      nonZeroBodies.push(doc.body);
      seamTargets.push({ chapterId: row.id, position: row.position, body: doc.body });
      if (dual) {
        driftRows.push({
          chapterId: row.id,
          hanCount: dual.hanCount,
          avgParaHan: dual.rhythm.avgParaHan,
          structColloqPer1k: dual.rhythm.structColloqPer1k,
          modalColloqPer1k: dual.rhythm.modalColloqPer1k,
        });
      }
    }
    const hasEmpty =
      !stripExportMarkers(doc.body) || inspected.hardIssues.some((i) => i.code === "empty");
    if (hasEmpty) {
      emptyChapterIds.push(row.id);
      issues.push({
        chapterId: row.id,
        position: row.position,
        severity: "error",
        code: "empty_chapter",
        detail: `${row.id}（第${row.position}章）正文为空`,
      });
    } else if (inspected.hardIssues.length > 0) {
      residueChapterIds.push(row.id);
      const labels = inspected.hardIssues.map((i) => i.label).join("、");
      issues.push({
        chapterId: row.id,
        position: row.position,
        severity: "error",
        code: "residue_detected",
        detail: `${row.id}（第${row.position}章）存在施工残留或格式硬伤：${labels}`,
      });
    }
    if (dual && dual.track1.length > 0) {
      hygieneFlaggedIds.push(row.id);
      issues.push({
        chapterId: row.id,
        position: row.position,
        severity: opts.strictHygiene ? "error" : "warn",
        code: "hygiene_track1",
        detail: `${row.id}：[卫生] ${dual.track1
          .map((d) => `${d.code}`)
          .slice(0, 4)
          .join("、")}`,
      });
    }
    if (inspected.softHints.length > 0) {
      issues.push({
        chapterId: row.id,
        position: row.position,
        severity: "warn",
        code: "soft_hint",
        detail: `${row.id}：${inspected.softHints.map((h) => h.label).join("、")}`,
      });
    }
  }

  const voiceBaseline =
    nonZeroBodies.length >= VOICE_BASELINE_MIN_CHAPTERS
      ? computeVoiceBaseline(nonZeroBodies)
      : null;
  const driftTrend = computeDriftTrend(driftRows);
  const seamHints = detectSeamHomogeneity(seamTargets);

  return {
    report: {
      ok: !issues.some((item) => item.severity === "error"),
      chapterCount: targetRows.length,
      missingPositions,
      emptyChapterIds,
      residueChapterIds,
      ...(hygieneFlaggedIds.length > 0 ? { hygieneFlaggedIds } : {}),
      ...(voiceBaseline ? { voiceBaseline } : {}),
      ...(driftTrend ? { driftTrend } : {}),
      ...(seamHints.length > 0 ? { seamHints } : {}),
      issues,
    },
    rows,
    docs,
  };
}

/** 导出前机械预检：检查缺章、空稿、施工残留、轨 1 卫生告警与跨章漂移。 */
export async function preflightBookExport(
  workPath: string,
  opts: { finalOnly?: boolean; onlyFinal?: boolean; strictHygiene?: boolean } = {},
): Promise<ExportPreflightReport> {
  return (await preflightBookExportInternal(workPath, opts)).report;
}
