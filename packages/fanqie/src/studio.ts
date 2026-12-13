/**
 * 浏览器安全的工作室纯 TS 诊断与脉搏出口（零 node:* 依赖）：
 * 供渲染层中栏按幕连读接缝透视、双轨质检、声线基准卡、热态 60 行健康度与大纲看板生命周期脉搏本地 1ms 计算。
 */
export { openingGuide } from "./domain/opening.js";
export type { BookPace } from "./domain/pace.js";
export {
  assessHotStateHealth,
  hotStateAsOf,
  seamTimeJumpWarning,
  type HotStateHealth,
} from "./bible/view.js";
export {
  inspectActRadar,
  inspectRangeSeams,
  inspectSeam,
  type ActRadarReport,
  type RangeSeamsReport,
  type SeamDiagnostic,
} from "./domain/diagnostics.js";
export {
  formatInspectHintsForReview,
  inspectChapterDualTrack,
  inspectChapterText,
  type ChapterInspectIssue,
  type ChapterInspectMetrics,
  type ChapterInspectReport,
  type DualTrackDiagnostic,
  type DualTrackInspectOptions,
  type DualTrackInspectReport,
  type RhythmMetrics,
} from "./domain/inspect.js";
export {
  computeWorkLifecyclePulse,
  parsePublishedPosition,
  type LifecyclePulseInput,
  type LifecycleReminder,
  type WorkLifecyclePulse,
  type WorkLifecycleStage,
} from "./domain/lifecycle.js";
export {
  RHYTHM_INTENTS,
  RHYTHM_INTENT_LABELS,
  type ChapterRhythmIntent,
} from "./domain/plan-fields.js";
export {
  DEFAULT_FORBIDDEN_HINTS,
  formatForPlatformCopy,
  scanForbiddenWords,
  type ForbiddenScanResult,
  type ForbiddenWordHit,
  type PlatformCopyOptions,
} from "./domain/preflight-copy.js";
export {
  ALL_DIAGNOSTIC_CODES,
  DIAGNOSTIC_META,
  HYGIENE_CODES,
  VITALITY_CODES,
  countHan,
  countHanAndFanqie,
  isWideParagraphMode,
  semiClassicalLimit,
  type DiagnosticCode,
  type DiagnosticCodeMeta,
  type DiagnosticTrack,
  type HygieneCode,
  type VitalityCode,
} from "./domain/rules.js";
export {
  computeDriftTrend,
  computeVoiceBaseline,
  detectCrossChapterCliches,
  detectSeamHomogeneity,
  findOverdueForeshadowing,
  formatVoiceBaseline,
  type CrossChapterClicheAlert,
  type DriftTrendReport,
  type DriftTrendRowInput,
  type OverdueForeshadowing,
  type SeamHomogeneityAlert,
  type VoiceBaselineCard,
} from "./domain/voice-baseline.js";
