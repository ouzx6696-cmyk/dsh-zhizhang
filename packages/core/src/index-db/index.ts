export { buildCjkFtsQuery, toCjkSearchText } from "./cjk-fts.js";
export { closeAllIndexDbs, closeIndexDb } from "./sqlite-helpers.js";
export {
  removeChapterIndexEntries,
  searchChapterIndex,
  syncChapterIndex,
  upsertChapterIndexEntry,
  type ChapterIndexRow,
  type ParsedChapterIndexInput,
} from "./workspace-index.js";
export {
  deleteConversationRecord,
  getCurrentConversationId,
  hasStateMigration,
  importLegacyConversationsBatch,
  listConversationMetas,
  readConversationPayload,
  saveConversationRecord,
  setCurrentConversationId,
  type StoredConversationMeta,
  type StoredConversationRecord,
} from "./state-index.js";
