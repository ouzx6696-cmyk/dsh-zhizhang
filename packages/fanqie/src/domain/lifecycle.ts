/**
 * 作品创作生命周期脉搏、存稿续航与阶段体检纯 TS 计算器（零 node:* 依赖，浏览器与主进程共用）：
 *  - 自动识别创作阶段：冷启动立项 / 黄金三章 / 旧书待接管配平 / 常规连载；
 *  - 基于 publishedThrough 与 dailyTargetChars 计算已发边界、未发存稿章数与续航天数；
 *  - 按作品字数回看节点与 30/80/150 章节奏节点输出非侵入式体检提示。
 */
import type { BibleHotState, Thread } from "../bible/types.js";
import { assessHotStateHealth, type HotStateHealth } from "../bible/view.js";
import type { ChapterStatus } from "./status.js";
import { findOverdueForeshadowing, type OverdueForeshadowing } from "./voice-baseline.js";
import { computeSerialBuffer } from "../view/snapshot.js";

export type WorkLifecycleStage = "cold_start" | "golden_three" | "takeover_pending" | "serializing";

export interface LifecyclePulseInput {
  chapters: ReadonlyArray<{ id: string; position: number; wordCount: number; status?: string }>;
  publishedThrough?: string;
  dailyTargetChars?: number;
  voiceSamplesCount: number;
  hotState?: BibleHotState;
  threads?: readonly Thread[];
  volumesCount: number;
  lastHealthUpTo?: number;
}

export interface LifecycleReminder {
  kind:
    | "voice_lock"
    | "takeover"
    | "settlement"
    | "milestone_words"
    | "milestone_chapters"
    | "overdue_foreshadowing";
  label: string;
  detail: string;
  suggestedSkill:
    "takeover-book" | "extract-ledger" | "book-health" | "write-chapter" | "plan-outline";
}

export interface WorkLifecyclePulse {
  stage: WorkLifecycleStage;
  totalChapters: number;
  totalWords: number;
  latestPosition: number;
  publishedPosition: number;
  bufferChapters: number;
  bufferWords: number;
  dailyTargetChars: number;
  runwayDays: number;
  hotStateHealth: HotStateHealth;
  overdueForeshadowing: OverdueForeshadowing[];
  reminders: LifecycleReminder[];
}

const WORD_MILESTONES = [20_000, 80_000, 100_000, 150_000] as const;
const CHAPTER_MILESTONES = [30, 80, 150] as const;

export function parsePublishedPosition(
  publishedThrough: string | undefined,
  chapters: ReadonlyArray<{ id: string; position: number }> = [],
): number {
  const raw = publishedThrough?.trim();
  if (!raw) return 0;
  const exact = chapters.find((c) => c.id === raw);
  if (exact) return Math.max(0, exact.position);
  const m = /(\d+)/.exec(raw);
  return m ? Math.max(0, Number(m[1])) : 0;
}

function toChapterStatus(raw?: string): ChapterStatus {
  if (raw === "planned" || raw === "drafted" || raw === "reviewed" || raw === "final") return raw;
  return "drafted";
}

export function computeWorkLifecyclePulse(input: LifecyclePulseInput): WorkLifecyclePulse {
  const chapters = input.chapters;
  const totalChapters = chapters.length;
  const totalWords = chapters.reduce((sum, c) => sum + Math.max(0, c.wordCount), 0);
  const latestPosition = chapters.reduce((m, c) => Math.max(m, c.position), 0);
  const publishedPosition = parsePublishedPosition(input.publishedThrough, chapters);
  const dailyTargetChars = input.dailyTargetChars ?? 4000;
  const normalizedRows = chapters.map((c) => ({
    id: c.id,
    position: c.position,
    wordCount: Math.max(0, c.wordCount),
    status: toChapterStatus(c.status),
  }));
  const buffer = computeSerialBuffer(normalizedRows, {
    publishedThrough: input.publishedThrough,
    dailyTargetChars,
  });
  const bufferChapters = buffer.continuousFinalCount;
  const bufferWords = buffer.continuousFinalChars;
  const runwayDays = buffer.publishableDays ?? 0;
  const hotStateHealth = assessHotStateHealth(input.hotState, latestPosition);

  let stage: WorkLifecycleStage = "serializing";
  if (totalChapters === 0 && input.volumesCount === 0) {
    stage = "cold_start";
  } else if (totalChapters >= 10 && !input.hotState && input.voiceSamplesCount === 0) {
    stage = "takeover_pending";
  } else if (totalChapters <= 3) {
    stage = "golden_three";
  }

  const reminders: LifecycleReminder[] = [];
  if (stage === "takeover_pending") {
    reminders.push({
      kind: "takeover",
      label: "旧书待接管校准",
      detail: `已有 ${totalChapters} 章存量但尚未建立热态账与原生品味样段，建议运行 /takeover 完成摸底配平。`,
      suggestedSkill: "takeover-book",
    });
  } else if (
    [1, 2, 3].every((n) =>
      chapters.some(
        (c) =>
          c.position === n && c.wordCount > 0 && (c.status === "final" || n <= publishedPosition),
      ),
    ) &&
    input.voiceSamplesCount < 2
  ) {
    reminders.push({
      kind: "voice_lock",
      label: "锁定原生品味样段",
      detail: `当前仅有 ${input.voiceSamplesCount} 条品味样段；建议在稿纸中划选 2–4 段最顺手的原文「存为品味样段」。`,
      suggestedSkill: "write-chapter",
    });
  }

  if (hotStateHealth.needsSettlement && stage !== "takeover_pending") {
    reminders.push({
      kind: "settlement",
      label: "热态三向沉降",
      detail: hotStateHealth.reasons[0] ?? "建议刷新热态账并执行三向沉降。",
      suggestedSkill: "extract-ledger",
    });
  }

  const lastChecked = input.lastHealthUpTo ?? 0;
  const crossedChapter = [...CHAPTER_MILESTONES]
    .reverse()
    .find((m) => latestPosition >= m && lastChecked < m);
  if (crossedChapter) {
    reminders.push({
      kind: "milestone_chapters",
      label: `第 ${crossedChapter} 章长篇回检`,
      detail: `已跨过第 ${crossedChapter} 章节点，建议先实读最近一幕，再按需运行 /health 对照早期基准幕拍文风 X 光片。`,
      suggestedSkill: "book-health",
    });
  } else {
    const crossedWords = [...WORD_MILESTONES]
      .reverse()
      .find((w) => totalWords >= w && latestPosition - lastChecked >= 8);
    if (crossedWords) {
      reminders.push({
        kind: "milestone_words",
        label: `${Math.round(crossedWords / 10_000)} 万字回看`,
        detail: `全书已达 ${totalWords.toLocaleString("zh-CN")} 字，可按实际进度回读接缝与长线承诺。`,
        suggestedSkill: "book-health",
      });
    }
  }

  const overdueForeshadowing = input.threads
    ? findOverdueForeshadowing(input.threads, latestPosition + 1)
    : [];
  if (overdueForeshadowing.length > 0) {
    const first = overdueForeshadowing[0];
    reminders.push({
      kind: "overdue_foreshadowing",
      label: `${overdueForeshadowing.length} 条逾期伏笔待回收`,
      detail: first ? first.message : "存在计划回收章号已过的开放伏笔。",
      suggestedSkill: "plan-outline",
    });
  }

  return {
    stage,
    totalChapters,
    totalWords,
    latestPosition,
    publishedPosition,
    bufferChapters,
    bufferWords,
    dailyTargetChars,
    runwayDays,
    hotStateHealth,
    overdueForeshadowing,
    reminders,
  };
}
