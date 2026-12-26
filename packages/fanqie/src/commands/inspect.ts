/**
 * 作品级双轨质检、声线基准卡、跨章漂移与逾期伏笔命令（供 fanqie.work.inspect RPC 与 quality_gate 复用）。
 */
import { isAppError } from "@zhizhang/core/errors";
import { mapFiles } from "@zhizhang/core/fs";
import { systemClock } from "@zhizhang/core/clock";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { createBibleStore } from "../bible/store.js";
import { seamTimeJumpWarning } from "../bible/view.js";
import { resolveWorkPace } from "../context/pace-resolve.js";
import {
  inspectDuplicateTitles,
  inspectRangeSeams,
  type SeamDiagnostic,
} from "../domain/diagnostics.js";
import { readWorkMeta } from "../storage/work.js";
import { computeSerialBuffer, type SerialBufferMetrics } from "../view/snapshot.js";
import { inspectChapterDualTrack, type DualTrackInspectReport } from "../domain/inspect.js";
import { VOICE_BASELINE_MIN_CHAPTERS, VOICE_BASELINE_WINDOW } from "../domain/rules.js";
import {
  computeDriftTrend,
  computeVoiceBaseline,
  detectCrossChapterCliches,
  findOverdueForeshadowing,
  type CrossChapterClicheAlert,
  type DriftTrendReport,
  type OverdueForeshadowing,
  type SeamHomogeneityAlert,
  type VoiceBaselineCard,
} from "../domain/voice-baseline.js";
import { listChapters, readChapter } from "./chapter.js";
import { readWorkPlan } from "./plan.js";

export interface WorkInspectOptions {
  rows?: Awaited<ReturnType<typeof listChapters>>;
  signal?: AbortSignal;
  onBody?: (id: string, body: string) => void;
  chapterIds?: readonly string[];
  actId?: string;
  includeSeams?: boolean;
  includeVoiceBaseline?: boolean;
  includeOverdueForeshadowing?: boolean;
  codes?: readonly string[];
  limit?: number;
  readonly?: boolean;
}

export interface ChapterWorkInspectItem {
  chapterId: string;
  position: number;
  title: string;
  status: string;
  revision: string;
  report: DualTrackInspectReport;
}

// 质检期间编辑器仍可写。返回结果前核对本次范围，失效报告只能用于参考。
export async function changedDuringInspection(
  work: string,
  rows: readonly { id: string; revision: string }[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!rows.length) return [];
  // 小范围直接核对正文，而不是另起一次全书只读扫描。不能只依赖文件时间戳。
  if (rows.length <= 32) {
    const changed = await mapFiles(
      rows,
      async (row) => {
        signal?.throwIfAborted();
        const doc = await readChapter(work, row.id).catch((error) => {
          if (isAppError(error, "input.not_found")) return undefined;
          throw error;
        });
        return doc?.meta.id !== row.id || doc.meta.revision !== row.revision;
      },
      8,
    );
    signal?.throwIfAborted();
    return rows.filter((_, index) => changed[index]).map((row) => row.id);
  }
  const latest = await listChapters(work, { readonly: true });
  signal?.throwIfAborted();
  const versions = new Map(latest.map((row) => [row.id, row.revision]));
  return rows.filter((row) => versions.get(row.id) !== row.revision).map((row) => row.id);
}
export interface WorkInspectResult {
  buffer: SerialBufferMetrics;
  duplicateTitles: ReturnType<typeof inspectDuplicateTitles>;
  changedIds: string[];
  failedIds: string[];
  chapterCount: number;
  totalHan: number;
  totalFanqie: number;
  hygieneFlagged: number;
  vitalityFlagged: number;
  codeCounts: Record<string, number>;
  chapters: ChapterWorkInspectItem[];
  seams?: SeamDiagnostic[];
  seamHints?: SeamHomogeneityAlert[];
  driftTrend?: DriftTrendReport | null;
  crossChapterCliches?: CrossChapterClicheAlert[];
  voiceBaseline?: VoiceBaselineCard | null;
  overdueForeshadowing?: OverdueForeshadowing[];
}

export async function inspectWorkCommand(
  workPath: string,
  opts: WorkInspectOptions = {},
  lock: LockService = defaultLockService,
): Promise<WorkInspectResult> {
  const readonlyOpts = opts.readonly ? { readonly: true } : undefined;
  const [rows, pace, plan, bible, meta] = await Promise.all([
    opts.rows ?? listChapters(workPath, readonlyOpts),
    resolveWorkPace(workPath).catch(() => "fast" as const),
    readWorkPlan(workPath).catch(() => ({
      volumes: [],
      outlines: [],
      card: undefined,
      foundation: undefined,
    })),
    createBibleStore(lock, systemClock)
      .read(workPath)
      .catch(() => undefined),
    readWorkMeta(workPath),
  ]);

  const genre = plan.card?.genre ?? "";
  const sortedRows = [...rows].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));

  let targetRows = sortedRows;
  if (opts.chapterIds !== undefined) {
    const wanted = new Set(opts.chapterIds);
    targetRows = sortedRows.filter((r) => wanted.has(r.id));
  } else if (opts.actId) {
    const act = plan.volumes.flatMap((v) => v.acts).find((a) => a.id === opts.actId);
    if (!act) targetRows = [];
    else {
      targetRows = sortedRows.filter(
        (r) => r.position >= act.startChapter && r.position <= act.endChapter,
      );
    }
  }
  if (opts.limit !== undefined && opts.limit > 0) {
    targetRows = targetRows.slice(0, opts.limit);
  }

  const codeFilter =
    opts.codes && opts.codes.length > 0 ? new Set(opts.codes.map((c) => c.trim())) : null;

  const loadedDocs = await mapFiles(
    targetRows,
    async (row) => {
      opts.signal?.throwIfAborted();
      const doc = await readChapter(workPath, row.id).catch(() => undefined);
      return {
        row,
        doc: doc?.meta.id === row.id && doc.meta.revision === row.revision ? doc : undefined,
      };
    },
    8,
  );
  const failedIds = loadedDocs.filter((item) => !item.doc).map((item) => item.row.id);
  const present = new Set(targetRows.map((row) => row.id));
  for (const id of opts.chapterIds ?? []) if (!present.has(id)) failedIds.push(id);

  const codeCounts: Record<string, number> = {};
  const chapters: ChapterWorkInspectItem[] = [];
  const seamInput: Array<{
    chapterId: string;
    position: number;
    body: string;
    timeJumpWarning?: string;
  }> = [];
  const driftRows = [];
  const clicheRows = [];
  let totalHan = 0;
  let totalFanqie = 0;
  let hygieneFlagged = 0;
  let vitalityFlagged = 0;

  for (const { row, doc } of loadedDocs) {
    opts.signal?.throwIfAborted();
    if (!doc) continue;
    opts.onBody?.(row.id, doc.body);
    const rawReport = inspectChapterDualTrack(doc.body, {
      title: doc.meta.title || row.title,
      writing: meta.writing,
      pace,
      genre,
      expectedPosition: row.position,
    });
    totalHan += rawReport.hanCount;
    totalFanqie += rawReport.fanqieCount;

    for (const d of rawReport.track1) {
      codeCounts[d.code] = (codeCounts[d.code] ?? 0) + 1;
    }
    for (const d of rawReport.track2) {
      codeCounts[d.code] = (codeCounts[d.code] ?? 0) + 1;
    }

    const report: DualTrackInspectReport = codeFilter
      ? {
          ...rawReport,
          track1: rawReport.track1.filter((d) => codeFilter.has(d.code)),
          track2: rawReport.track2.filter((d) => codeFilter.has(d.code)),
          exemptions: rawReport.exemptions.filter((d) => codeFilter.has(d.code)),
        }
      : rawReport;

    // codes 仅控制展示，不允许把未通过的稿件筛成通过。
    if (rawReport.track1.length > 0) hygieneFlagged += 1;
    if (rawReport.track2.length > 0) vitalityFlagged += 1;

    chapters.push({
      chapterId: row.id,
      position: row.position,
      title: doc.meta.title || row.title,
      status: row.status,
      revision: row.revision,
      report,
    });
    seamInput.push({
      chapterId: row.id,
      position: row.position,
      body: doc.body,
      timeJumpWarning: seamTimeJumpWarning(bible, row.position),
    });
    driftRows.push({
      chapterId: row.id,
      hanCount: rawReport.hanCount,
      avgParaHan: rawReport.rhythm.avgParaHan,
      structColloqPer1k: rawReport.rhythm.structColloqPer1k,
      modalColloqPer1k: rawReport.rhythm.modalColloqPer1k,
    });
    clicheRows.push({
      chapterId: row.id,
      position: row.position,
      firstOrderMatches: rawReport.firstOrderMatches,
    });
  }

  const allCliches = detectCrossChapterCliches(clicheRows);
  const crossChapterCliches = allCliches.filter((item) => !codeFilter || codeFilter.has(item.code));
  for (const item of allCliches) {
    codeCounts[item.code] = (codeCounts[item.code] ?? 0) + 1;
  }
  const driftTrend = computeDriftTrend(driftRows);

  let seams: SeamDiagnostic[] | undefined;
  let seamHints: SeamHomogeneityAlert[] | undefined;
  if (opts.includeSeams) {
    const seamRes = inspectRangeSeams(seamInput);
    seams = seamRes.seams;
    seamHints = seamRes.homogeneityAlerts;
  }

  let voiceBaseline: VoiceBaselineCard | null | undefined;
  if (opts.includeVoiceBaseline) {
    const lastPosition = targetRows.at(-1)?.position ?? 0;
    const nonZeroRows = sortedRows.filter((r) => r.position > 0 && r.position <= lastPosition);
    if (nonZeroRows.length >= VOICE_BASELINE_MIN_CHAPTERS) {
      const recent = nonZeroRows.slice(-VOICE_BASELINE_WINDOW);
      const bodiesById = new Map<string, string>();
      for (const item of seamInput) bodiesById.set(item.chapterId, item.body);
      const vbBodies: string[] = [];
      for (const r of recent) {
        const cached = bodiesById.get(r.id);
        if (cached !== undefined) {
          vbBodies.push(cached);
        } else {
          opts.signal?.throwIfAborted();
          const doc = await readChapter(workPath, r.id).catch(() => undefined);
          if (doc?.body && doc.meta.revision === r.revision) vbBodies.push(doc.body);
        }
      }
      voiceBaseline = computeVoiceBaseline(vbBodies);
    } else {
      voiceBaseline = null;
    }
  }

  let overdueForeshadowing: OverdueForeshadowing[] | undefined;
  if (opts.includeOverdueForeshadowing) {
    const maxPos = sortedRows.reduce((m, r) => Math.max(m, r.position), 0);
    overdueForeshadowing = bible ? findOverdueForeshadowing(bible.threads, maxPos + 1) : [];
  }

  const changedIds = await changedDuringInspection(workPath, targetRows, opts.signal);
  return {
    buffer: computeSerialBuffer(sortedRows, meta),
    duplicateTitles: inspectDuplicateTitles(sortedRows, plan.volumes, present),
    changedIds,
    failedIds,
    chapterCount: chapters.length,
    totalHan,
    totalFanqie,
    hygieneFlagged,
    vitalityFlagged,
    codeCounts,
    chapters,
    ...(seams !== undefined ? { seams } : {}),
    ...(seamHints !== undefined ? { seamHints } : {}),
    ...(driftTrend !== null ? { driftTrend } : {}),
    ...(crossChapterCliches.length > 0 ? { crossChapterCliches } : {}),
    ...(voiceBaseline !== undefined ? { voiceBaseline } : {}),
    ...(overdueForeshadowing !== undefined ? { overdueForeshadowing } : {}),
  };
}
