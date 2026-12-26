export {
  buildChapterContext,
  buildChapterContextWithDiagnostics,
  extractMatchExcerpt,
  formatHandoffNatural,
  retrieveEarlyChapters,
  tokenize2Grams,
  type ActProseChapter,
  type BookPlanContext,
  type ChapterContextInput,
  type ContextDiagnostics,
  type ContextLayerDiagnostic,
  type EarlyChapterDoc,
  type PreviousTextMode,
  type ReferenceCardContext,
  type RetrievedChapterHit,
} from "./builder.js";
export {
  detectAiCollapsedCastNames,
  extractMeaningfulTail,
  lintL0NativeSamples,
  type ContextCompileWarnings,
} from "./l0-lint.js";
export { assembleChapterContext } from "./prepare.js";
export { previewChapterContext, describePreparedContext } from "./preview.js";
export type {
  ChapterContextRequest,
  ContextOptions,
  ContextPreviewResult,
  PreparedChapter,
} from "./prepare-types.js";
export { resolveWorkPace } from "./pace-resolve.js";
export { assertContextProof, ContextProofSchema, type ContextProof } from "./proof.js";
