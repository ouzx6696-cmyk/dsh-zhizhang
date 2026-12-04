export {
  buildChapterContext,
  buildChapterContextWithDiagnostics,
  extractMatchExcerpt,
  formatHandoffNatural,
  retrieveEarlyChapters,
  tokenize2Grams,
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
  assembleChapterContext,
  previewChapterContext,
  type ChapterContextRequest,
  type ContextPreviewResult,
  type PreparedChapter,
} from "./prepare.js";
export { resolveWorkPace } from "./pace-resolve.js";
