/**
 * 卷 → 幕 → 章三级纲要规范化与统一解析器：
 * 1. 自动为缺省起止章号或 id 的幕推导稳定区间与唯一标识；
 * 2. 以“单章覆盖 > 全局 plan/outline.json > 无”的单一真源规则定位任意章节的卷、幕、章纲与下章预告。
 */
import { PlanDirectionsSchema, type PlanDirections } from "./plan-fields.js";
import {
  RHYTHM_INTENT_LABELS,
  type ActStatus,
  type BookAct,
  type BookCardOutput,
  type BookFoundationOutput,
  type BookVolume,
  type ChapterOutlineItem,
  type ChapterRhythmIntent,
} from "./plan-schemas.js";

export type { ActStatus, BookAct, BookVolume, ChapterOutlineItem, ChapterRhythmIntent };

export interface NormalizedAct extends PlanDirections {
  id: string;
  volume: number;
  index: number;
  title: string;
  startChapter: number;
  endChapter: number;
  goal: string;
  escalation?: string;
  climax?: string;
  hookTrigger?: string;
  antagonistAgenda?: string;
  focalMinorCast?: string;
  stateLockIn?: string;
  stateLockOut?: string;
  acceptedAt?: string;
  status: ActStatus;
}

export interface NormalizedVolume extends PlanDirections {
  volume: number;
  title: string;
  summary: string;
  startChapter: number;
  endChapter: number;
  entryCondition?: string;
  exitGoal?: string;
  acts: NormalizedAct[];
}

export interface WorkPlanView {
  card?: BookCardOutput;
  foundation?: BookFoundationOutput;
  volumes: NormalizedVolume[];
  outlines: ChapterOutlineItem[];
}

export interface ResolvedChapterPlan {
  position: number;
  volume?: NormalizedVolume;
  act?: NormalizedAct;
  actProgress?: { index: number; total: number };
  outlineSource: "chapter-override" | "book-outline" | "none";
  outlineItem?: ChapterOutlineItem;
  outlineText: string;
  involvedEntities: string[];
  payoffThreads: string[];
  nextChapter?: ChapterOutlineItem;
}

function normalizeActsForVolume(volume: BookVolume): NormalizedAct[] {
  const rawActs: BookAct[] = volume.acts ?? [];
  if (rawActs.length === 0) return [];
  const volStart = Math.max(1, volume.startChapter);
  const volEnd = Math.max(volStart, volume.endChapter);
  const totalChapters = volEnd - volStart + 1;
  const span = Math.max(1, Math.floor(totalChapters / rawActs.length));

  const actSeqRe = new RegExp(`^v${volume.volume}-a(\\d+)$`);
  const usedIds = new Set<string>();
  let maxActSeq = 0;
  for (const act of rawActs) {
    const id = act.id?.trim();
    if (!id) continue;
    usedIds.add(id);
    const m = actSeqRe.exec(id);
    if (m) maxActSeq = Math.max(maxActSeq, Number(m[1]));
  }

  return rawActs.map((act, idx) => {
    const defaultStart = Math.min(volEnd, volStart + idx * span);
    const defaultEnd =
      idx === rawActs.length - 1 ? volEnd : Math.min(volEnd, defaultStart + span - 1);
    const startChapter =
      act.startChapter !== undefined && act.startChapter >= 1 ? act.startChapter : defaultStart;
    const endChapter =
      act.endChapter !== undefined && act.endChapter >= startChapter
        ? act.endChapter
        : Math.max(startChapter, defaultEnd);
    let actId = act.id?.trim() ?? "";
    if (!actId) {
      do {
        maxActSeq += 1;
        actId = `v${volume.volume}-a${maxActSeq}`;
      } while (usedIds.has(actId));
      usedIds.add(actId);
    }
    return {
      ...PlanDirectionsSchema(act),
      id: actId,
      volume: volume.volume,
      index: idx + 1,
      title: act.title,
      startChapter,
      endChapter,
      goal: act.goal,
      ...(act.escalation ? { escalation: act.escalation } : {}),
      ...(act.climax ? { climax: act.climax } : {}),
      ...(act.hookTrigger ? { hookTrigger: act.hookTrigger } : {}),
      ...(act.antagonistAgenda ? { antagonistAgenda: act.antagonistAgenda } : {}),
      ...(act.focalMinorCast ? { focalMinorCast: act.focalMinorCast } : {}),
      ...(act.stateLockIn ? { stateLockIn: act.stateLockIn } : {}),
      ...(act.stateLockOut ? { stateLockOut: act.stateLockOut } : {}),
      ...(act.acceptedAt ? { acceptedAt: act.acceptedAt } : {}),
      status: act.status ?? "planned",
    };
  });
}

export function normalizeVolumes(volumes: readonly BookVolume[]): NormalizedVolume[] {
  return [...volumes]
    .sort((a, b) => a.volume - b.volume || a.startChapter - b.startChapter)
    .map((vol) => ({
      ...PlanDirectionsSchema(vol),
      volume: vol.volume,
      title: vol.title,
      summary: vol.summary,
      startChapter: vol.startChapter,
      endChapter: Math.max(vol.startChapter, vol.endChapter),
      ...(vol.entryCondition ? { entryCondition: vol.entryCondition } : {}),
      ...(vol.exitGoal ? { exitGoal: vol.exitGoal } : {}),
      acts: normalizeActsForVolume(vol),
    }));
}

export function formatOutlineRecord(outline: Record<string, string>): string {
  return Object.entries(outline)
    .filter(([, v]) => v.trim().length > 0)
    .map(([k, v]) => `${k}：${v.trim()}`)
    .join("\n");
}

export function directionFields(item: PlanDirections) {
  return {
    ...(item.continuity ? { 接续: item.continuity } : {}),
    ...(item.pov ? { 视角: item.pov } : {}),
    ...(item.revealLimit ? { 揭示上限: item.revealLimit } : {}),
    ...(item.prerequisites?.length ? { 前置证据: item.prerequisites.join("；") } : {}),
    ...(item.characters?.length ? { 点名人物: item.characters.join("、") } : {}),
    ...(item.rules?.length ? { 点名规则: item.rules.join("、") } : {}),
    ...(item.closing ? { 收笔位置: item.closing } : {}),
    ...(item.volumeEnd ? { 卷末: "是" } : {}),
  };
}

function promiseFields(item: ChapterOutlineItem) {
  return {
    ...directionFields(item),
    ...(item.promiseChoice?.trim() ? { 承诺相关选择: item.promiseChoice } : {}),
    ...(item.promiseConsequence?.trim() ? { 选择造成的后果: item.promiseConsequence } : {}),
    ...(item.deferUntil ? { 延至: "第" + item.deferUntil + "章" } : {}),
    ...(item.deferReason?.trim() ? { 暂缓缘由: item.deferReason } : {}),
  };
}

export function formatChapterOutlineItem(item: ChapterOutlineItem): string {
  const lines = [
    `标题：${item.title}`,
    `梗概：${item.synopsis}`,
    `核心冲突：${item.conflict}`,
    `章末钩子：${item.hook}`,
    ...Object.entries(promiseFields(item)).map(([k, v]) => k + "：" + v),
  ];
  if (item.rhythmIntent) {
    lines.push(`戏剧呼吸：${RHYTHM_INTENT_LABELS[item.rhythmIntent]}`);
  }
  if (item.emotionBeat) lines.push(`情绪节拍：${item.emotionBeat}`);
  if (item.involvedEntities?.length) {
    lines.push(`预计出场：${item.involvedEntities.join("、")}`);
  }
  if (item.payoffThreads?.length) {
    lines.push(`关联伏笔：${item.payoffThreads.join("；")}`);
  }
  return lines.join("\n");
}

export function outlineItemToRecord(item: ChapterOutlineItem): Record<string, string> {
  return {
    梗概: item.synopsis,
    冲突: item.conflict,
    钩子: item.hook,
    ...promiseFields(item),
    ...(item.emotionBeat ? { 情绪节拍: item.emotionBeat } : {}),
    ...(item.involvedEntities?.length ? { 出场实体: item.involvedEntities.join("、") } : {}),
    ...(item.payoffThreads?.length ? { 关联伏笔: item.payoffThreads.join("；") } : {}),
  };
}

export function resolveChapterPlan(params: {
  position: number;
  volumes: readonly NormalizedVolume[];
  outlines: readonly ChapterOutlineItem[];
  chapterOverride?: string | Record<string, string>;
  fallbackText?: string;
}): ResolvedChapterPlan {
  const { position, volumes, outlines, chapterOverride, fallbackText } = params;
  const outlineItem = outlines.find((o) => o.position === position);
  const nextChapter = outlines.find((o) => o.position === position + 1);

  const volume =
    (outlineItem?.volume !== undefined
      ? volumes.find((v) => v.volume === outlineItem.volume)
      : undefined) ?? volumes.find((v) => v.startChapter <= position && v.endChapter >= position);

  const act =
    (outlineItem?.actId && volume
      ? volume.acts.find((a) => a.id === outlineItem.actId)
      : undefined) ??
    volume?.acts.find((a) => a.startChapter <= position && a.endChapter >= position);

  const actProgress = act
    ? {
        index: Math.max(1, position - act.startChapter + 1),
        total: Math.max(1, act.endChapter - act.startChapter + 1),
      }
    : undefined;

  const overrideText =
    typeof chapterOverride === "string"
      ? chapterOverride.trim()
      : chapterOverride && Object.keys(chapterOverride).length > 0
        ? formatOutlineRecord(chapterOverride)
        : "";
  const isSameAsBookOutline =
    outlineItem !== undefined &&
    overrideText.length > 0 &&
    overrideText === formatOutlineRecord(outlineItemToRecord(outlineItem));

  let outlineSource: ResolvedChapterPlan["outlineSource"] = "none";
  let outlineText = fallbackText ?? "";
  if (overrideText && !isSameAsBookOutline) {
    outlineSource = "chapter-override";
    outlineText = overrideText;
  } else if (outlineItem) {
    outlineSource = "book-outline";
    outlineText = formatChapterOutlineItem(outlineItem);
  }

  return {
    position,
    ...(volume ? { volume } : {}),
    ...(act ? { act } : {}),
    ...(actProgress ? { actProgress } : {}),
    outlineSource,
    ...(outlineItem ? { outlineItem } : {}),
    outlineText,
    involvedEntities: outlineItem?.involvedEntities ?? [],
    payoffThreads: outlineItem?.payoffThreads ?? [],
    ...(nextChapter ? { nextChapter } : {}),
  };
}
