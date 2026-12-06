export type { TextHighlightRange, TextSurface } from "./TextSurface.js";
export {
  TextareaSurface,
  getCustomHighlightApi,
  supportsCustomHighlight,
  type TextareaSurfaceOptions,
} from "./TextareaSurface.js";
export { findMatches, matchFrom, matchesToHighlights, type TextMatchRange } from "./find.js";
export {
  DRAFTS_DIR,
  articleDraftKey,
  chapterDraftKey,
  clearDraft,
  draftFileName,
  draftFilePath,
  otherDraftKeys,
  readDraft,
  writeDraft,
  type DraftEntry,
  type DraftFileBackend,
} from "./drafts.js";
