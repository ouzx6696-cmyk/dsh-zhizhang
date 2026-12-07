export type { TextHighlightRange, TextSurface } from "./TextSurface.js";
export {
  TextareaSurface,
  getCustomHighlightApi,
  supportsCustomHighlight,
  type TextareaSurfaceOptions,
} from "./TextareaSurface.js";
export { findMatches, matchFrom, matchesToHighlights, type TextMatchRange } from "./find.js";
export {
  articleDraftKey,
  chapterDraftKey,
  clearDraft,
  otherDraftKeys,
  readDraft,
  writeDraft,
  type DraftEntry,
} from "./drafts.js";
