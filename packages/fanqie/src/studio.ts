/**
 * 浏览器安全的工作室纯 TS 诊断与脉搏出口（零 node:* 依赖）：
 * 供渲染层中栏按幕连读接缝透视、热态 60 行健康度与大纲看板生命周期脉搏本地 1ms 计算。
 */
export {
  assessHotStateHealth,
  hotStateAsOf,
  seamTimeJumpWarning,
  type HotStateHealth,
} from "./bible/view.js";
export { inspectSeam, type SeamDiagnostic } from "./domain/diagnostics.js";
export {
  inspectChapterText,
  type ChapterInspectIssue,
  type ChapterInspectMetrics,
  type ChapterInspectReport,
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
