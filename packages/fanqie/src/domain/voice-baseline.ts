/**
 * 番茄长篇跨章声线基准卡、字数加权漂移趋势、跨章套话复读与起收同质雷达（浏览器安全、零 node:* 依赖）。
 */
import type { Thread } from "../bible/types.js";
import {
  CROSS_CLICHE_MIN_CHAPTERS,
  CROSS_CLICHE_WINDOW,
  DRIFT_AVG_PARA_DELTA,
  DRIFT_AVG_PARA_MIN,
  DRIFT_MODAL_DELTA,
  DRIFT_MODAL_MAX,
  DRIFT_STRUCT_DELTA,
  DRIFT_STRUCT_MAX,
  EXCL_RE,
  SEAM_TEMPLATE_END_RE,
  SEAM_TIME_JUMP_MIN_RUN,
  SEAM_TIME_JUMP_RE,
  STRUCT_COLLOQ_RE,
  VOICE_BASELINE_MIN_CHAPTERS,
  VOICE_BASELINE_MIN_HAN,
  VOICE_BASELINE_WINDOW,
  countHan,
  isSeparatorOrSceneBreak,
} from "./rules.js";

const QUOTED_DLG_RE = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g;
const DLG_OPEN_QUOTES = new Set(["“", "「", "『", '"']);
const DLG_CLOSE_QUOTES = new Set(["”", "」", "』", '"']);

export interface VoiceBaselineCard {
  windowChapters: number;
  avgParaHan: number;
  ge80ParaPct: number;
  dialogueParaPct: number;
  bareDialoguePct: number;
  exclPer1k: number;
  structColloqPer1k: number;
  summaryLine: string;
}

export interface DriftTrendRowInput {
  chapterId: string;
  hanCount: number;
  avgParaHan: number;
  structColloqPer1k: number;
  modalColloqPer1k: number;
}

export interface DriftTrendReport {
  fromChapter: string;
  toChapter: string;
  windowSize: number;
  avgParaHan: [number, number];
  structColloqPer1k: [number, number];
  modalColloqPer1k: [number, number];
  status: "stable" | "drift";
  flags: string[];
  summaryLine: string;
}

export interface CrossChapterClicheAlert {
  code: "cliche_cross_repeat";
  term: string;
  chapters: string[];
  message: string;
}

export interface SeamHomogeneityAlert {
  kind: "consecutive_time_jump" | "template_ending";
  chapters?: string[];
  chapterId?: string;
  match?: string;
  message: string;
}

export interface OverdueForeshadowing {
  threadId: string;
  title: string;
  opened: number;
  plannedPayoff: number;
  currentPosition: number;
  overdueBy: number;
  message: string;
}

function roundTo(val: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

export function formatVoiceBaseline(
  vb: Omit<VoiceBaselineCard, "summaryLine"> | VoiceBaselineCard,
): string {
  return (
    `段均 ${vb.avgParaHan} 字｜≥80字 ${vb.ge80ParaPct}%｜` +
    `对话 ${vb.dialogueParaPct}%（裸对话 ${vb.bareDialoguePct}%）｜` +
    `！/千 ${vb.exclPer1k}｜的了着 ${vb.structColloqPer1k}/千`
  );
}

/** 从最近章正文计算近 10 章声线基准卡；少于 10 章或总汉字 < 3000 时返回 null。 */
export function computeVoiceBaseline(
  bodies: readonly string[],
  opts: { minChapters?: number } = {},
): VoiceBaselineCard | null {
  const minChapters = opts.minChapters ?? VOICE_BASELINE_MIN_CHAPTERS;
  const windowed =
    bodies.length > VOICE_BASELINE_WINDOW ? bodies.slice(-VOICE_BASELINE_WINDOW) : bodies;
  let totHan = 0;
  let pCnt = 0;
  let ge80Cnt = 0;
  let dlgCnt = 0;
  let bareDlgCnt = 0;
  let exclCnt = 0;
  let structCnt = 0;
  let validChapters = 0;

  for (const rawBody of windowed) {
    const body = rawBody.replace(/\r\n?/g, "\n");
    let chHan = 0;
    for (const rawLn of body.split("\n")) {
      const s = rawLn.trim();
      if (!s || isSeparatorOrSceneBreak(s)) continue;
      const h = countHan(s);
      if (h <= 0) continue;
      chHan += h;
      pCnt += 1;
      if (h >= 80) ge80Cnt += 1;
      QUOTED_DLG_RE.lastIndex = 0;
      if (QUOTED_DLG_RE.test(s)) {
        dlgCnt += 1;
        const first = s[0] ?? "";
        const last = s[s.length - 1] ?? "";
        if (DLG_OPEN_QUOTES.has(first) && DLG_CLOSE_QUOTES.has(last)) {
          QUOTED_DLG_RE.lastIndex = 0;
          const outside = s.replace(QUOTED_DLG_RE, "");
          if (countHan(outside) === 0) bareDlgCnt += 1;
        }
      }
    }
    if (chHan > 0) {
      validChapters += 1;
      totHan += chHan;
      exclCnt += (body.match(EXCL_RE) ?? []).length;
      structCnt += (body.match(STRUCT_COLLOQ_RE) ?? []).length;
    }
  }

  if (validChapters < minChapters || pCnt === 0 || totHan < VOICE_BASELINE_MIN_HAN) {
    return null;
  }

  const base = {
    windowChapters: validChapters,
    avgParaHan: roundTo(totHan / pCnt, 1),
    ge80ParaPct: roundTo((ge80Cnt * 100) / pCnt, 1),
    dialogueParaPct: roundTo((dlgCnt * 100) / pCnt, 1),
    bareDialoguePct: dlgCnt > 0 ? roundTo((bareDlgCnt * 100) / dlgCnt, 1) : 0,
    exclPer1k: roundTo((exclCnt * 1000) / totHan, 1),
    structColloqPer1k: roundTo((structCnt * 1000) / totHan, 1),
  };
  return {
    ...base,
    summaryLine: formatVoiceBaseline(base),
  };
}

function weightedAvg(
  rows: readonly DriftTrendRowInput[],
  pick: (row: DriftTrendRowInput) => number,
  digits: number,
): number {
  let totWeight = 0;
  let sum = 0;
  for (const r of rows) {
    const w = Math.max(r.hanCount, 1);
    totWeight += w;
    sum += pick(r) * w;
  }
  return totWeight > 0 ? roundTo(sum / totWeight, digits) : 0;
}

/** 字数加权窗口漂移趋势（至少 3 章，窗口 3/2/1）：检出段长膨胀、口语脱水、语气发干。 */
export function computeDriftTrend(rows: readonly DriftTrendRowInput[]): DriftTrendReport | null {
  if (rows.length < 3) return null;
  const win = rows.length >= 6 ? 3 : rows.length >= 4 ? 2 : 1;
  const headRows = rows.slice(0, win);
  const tailRows = rows.slice(-win);

  const hAvgP = weightedAvg(headRows, (r) => r.avgParaHan, 1);
  const tAvgP = weightedAvg(tailRows, (r) => r.avgParaHan, 1);
  const hStruct = weightedAvg(headRows, (r) => r.structColloqPer1k, 1);
  const tStruct = weightedAvg(tailRows, (r) => r.structColloqPer1k, 1);
  const hModal = weightedAvg(headRows, (r) => r.modalColloqPer1k, 2);
  const tModal = weightedAvg(tailRows, (r) => r.modalColloqPer1k, 2);

  const avgParaDelta = roundTo(tAvgP - hAvgP, 1);
  const structDelta = roundTo(tStruct - hStruct, 1);
  const modalDelta = roundTo(tModal - hModal, 2);

  const flags: string[] = [];
  if (tAvgP > DRIFT_AVG_PARA_MIN && avgParaDelta >= DRIFT_AVG_PARA_DELTA) {
    flags.push("段长膨胀");
  }
  if (tStruct < DRIFT_STRUCT_MAX && structDelta <= DRIFT_STRUCT_DELTA) {
    flags.push("口语脱水");
  }
  if (tModal < DRIFT_MODAL_MAX && modalDelta <= DRIFT_MODAL_DELTA) {
    flags.push("语气发干");
  }

  const fromChapter = rows[0]?.chapterId ?? "";
  const toChapter = rows[rows.length - 1]?.chapterId ?? "";
  const status: "stable" | "drift" = flags.length === 0 ? "stable" : "drift";
  const statusLabel = status === "stable" ? "稳定" : `漂移预警：${flags.join("、")}`;

  return {
    fromChapter,
    toChapter,
    windowSize: win,
    avgParaHan: [hAvgP, tAvgP],
    structColloqPer1k: [hStruct, tStruct],
    modalColloqPer1k: [hModal, tModal],
    status,
    flags,
    summaryLine: `跨章漂移趋势（${fromChapter}→${toChapter}）：段均 ${hAvgP}→${tAvgP}｜的了着 ${hStruct}→${tStruct}｜语气 ${hModal}→${tModal}｜[${statusLabel}]`,
  };
}

/** 检测 10 章滑动窗口内重复出现 >=2 次的一阶套话（[生命力/cliche_cross_repeat]）。 */
export function detectCrossChapterCliches(
  rows: ReadonlyArray<{
    chapterId: string;
    position: number;
    firstOrderMatches: readonly string[];
  }>,
): CrossChapterClicheAlert[] {
  if (rows.length < CROSS_CLICHE_MIN_CHAPTERS) return [];
  const sorted = [...rows].sort((a, b) => a.position - b.position);
  const termHits = new Map<string, Array<{ position: number; chapterId: string }>>();
  for (const row of sorted) {
    for (const term of row.firstOrderMatches) {
      const list = termHits.get(term);
      if (list) list.push({ position: row.position, chapterId: row.chapterId });
      else termHits.set(term, [{ position: row.position, chapterId: row.chapterId }]);
    }
  }

  const alerts: CrossChapterClicheAlert[] = [];
  for (const [term, locs] of [...termHits.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (locs.length < CROSS_CLICHE_MIN_CHAPTERS) continue;
    const cluster: string[] = [];
    for (let i = 0; i < locs.length; i += 1) {
      const curr = locs[i];
      const prev = i > 0 ? locs[i - 1] : undefined;
      const next = i + 1 < locs.length ? locs[i + 1] : undefined;
      const prevClose = prev !== undefined && curr.position - prev.position <= CROSS_CLICHE_WINDOW;
      const nextClose = next !== undefined && next.position - curr.position <= CROSS_CLICHE_WINDOW;
      if (prevClose || nextClose) cluster.push(curr.chapterId);
    }
    if (cluster.length >= CROSS_CLICHE_MIN_CHAPTERS) {
      alerts.push({
        code: "cliche_cross_repeat",
        term,
        chapters: cluster,
        message: `一阶套话「${term}」跨章复读（${cluster.join("、")}）`,
      });
    }
  }
  return alerts;
}

/** 检测低噪结构同质化：连 ≥3 章时间跳转开篇 + 章尾模板预告套句。 */
export function detectSeamHomogeneity(
  chapters: ReadonlyArray<{ chapterId: string; position: number; body: string }>,
): SeamHomogeneityAlert[] {
  const ordered = [...chapters].sort((a, b) => a.position - b.position);
  const alerts: SeamHomogeneityAlert[] = [];
  let tjRun: string[] = [];
  let prevPos: number | undefined;

  const flushTj = () => {
    if (tjRun.length >= SEAM_TIME_JUMP_MIN_RUN) {
      alerts.push({
        kind: "consecutive_time_jump",
        chapters: [...tjRun],
        message: `连章时间跳转开篇（${tjRun.join("、")} 连续 ${tjRun.length} 章以时间跳跃起首）`,
      });
    }
    tjRun = [];
  };

  for (const ch of ordered) {
    const paras = ch.body
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((ln) => ln.trim())
      .filter((ln) => ln.length > 0 && !isSeparatorOrSceneBreak(ln));
    const head = paras[0] ?? "";
    const tail = paras.at(-1) ?? "";

    if (head && SEAM_TIME_JUMP_RE.test(head)) {
      if (prevPos !== undefined && ch.position === prevPos + 1) {
        tjRun.push(ch.chapterId);
      } else {
        flushTj();
        tjRun.push(ch.chapterId);
      }
    } else {
      flushTj();
    }
    prevPos = ch.position;

    if (tail) {
      const m = SEAM_TEMPLATE_END_RE.exec(tail);
      if (m) {
        alerts.push({
          kind: "template_ending",
          chapterId: ch.chapterId,
          match: m[0],
          message: `${ch.chapterId} 章尾出现模板预告套句（「${m[0]}」）`,
        });
      }
    }
  }
  flushTj();
  return alerts;
}

/** 扫描设定集开放伏笔，找出计划回收章号严格早于当前目标章（plannedPayoff < currentPosition）的逾期伏笔。 */
export function findOverdueForeshadowing(
  threads: readonly Thread[],
  currentPosition: number,
): OverdueForeshadowing[] {
  const overdue: OverdueForeshadowing[] = [];
  for (const t of threads) {
    if (t.status !== "open") continue;
    if (t.plannedPayoff === undefined || t.plannedPayoff <= 0) continue;
    if (t.plannedPayoff < currentPosition) {
      const overdueBy = currentPosition - t.plannedPayoff;
      overdue.push({
        threadId: t.id,
        title: t.title,
        opened: t.opened,
        plannedPayoff: t.plannedPayoff,
        currentPosition,
        overdueBy,
        message: `${t.title}（预计第 ${t.plannedPayoff} 章回收，现已至第 ${currentPosition} 章逾期 ${overdueBy} 章未核销）`,
      });
    }
  }
  return overdue.sort((a, b) => a.plannedPayoff - b.plannedPayoff || a.opened - b.opened);
}
