export { buildCjkFtsQuery, toCjkSearchText } from "./cjk-fts.js";
export { closeAllIndexDbs, closeIndexDb } from "./sqlite-helpers.js";
export {
  removeDocumentIndexEntries,
  searchDocumentIndex,
  syncDocumentIndex,
  upsertDocumentIndexEntry,
  type DocumentCollectionSpec,
  type DocumentIndexRow,
  type IndexAccessOptions,
  type ParsedDocumentIndexInput,
} from "./workspace-index.js";
export {
  deleteConversationRecord,
  getCurrentConversationId,
  listConversationMetas,
  readConversationPayload,
  saveConversationRecord,
  setCurrentConversationId,
  type StoredConversationMeta,
  type StoredConversationRecord,
} from "./state-index.js";
