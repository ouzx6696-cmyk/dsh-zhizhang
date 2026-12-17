import path from "node:path";
import {
  removeDocumentIndexEntries,
  searchDocumentIndex,
  syncDocumentIndex,
  upsertDocumentIndexEntry,
  type DocumentCollectionSpec,
  type DocumentIndexRow,
  type IndexAccessOptions,
  type ParsedDocumentIndexInput,
} from "@zhizhang/core/index-db";
import { WORKSPACE_META_DIR } from "@zhizhang/core/paths";

export type ChapterIndexRow = DocumentIndexRow;
export type ParsedChapterIndexInput = ParsedDocumentIndexInput;

export function chapterCollectionSpec(workPath: string): DocumentCollectionSpec {
  return {
    dbPath: path.join(workPath, WORKSPACE_META_DIR, "index.sqlite"),
    docsDir: path.join(workPath, "chapters"),
    extension: ".md",
  };
}

export async function syncChapterIndex(
  workPath: string,
  parseFile: (id: string, raw: string) => ParsedChapterIndexInput,
  options?: IndexAccessOptions,
): Promise<ChapterIndexRow[]> {
  return syncDocumentIndex(chapterCollectionSpec(workPath), parseFile, options);
}

export async function upsertChapterIndexEntry(
  workPath: string,
  filePath: string,
  entry: ParsedChapterIndexInput,
  options?: IndexAccessOptions,
): Promise<void> {
  return upsertDocumentIndexEntry(chapterCollectionSpec(workPath), filePath, entry, options);
}

export async function removeChapterIndexEntries(
  workPath: string,
  ids: readonly string[],
  options?: IndexAccessOptions,
): Promise<void> {
  return removeDocumentIndexEntries(chapterCollectionSpec(workPath), ids, options);
}

export async function searchChapterIndex(
  workPath: string,
  terms: readonly string[],
  limit: number,
  parseFile: (id: string, raw: string) => ParsedChapterIndexInput,
  options?: IndexAccessOptions & { beforePosition?: number; indexAlreadySynced?: boolean },
): Promise<string[] | null> {
  return searchDocumentIndex(chapterCollectionSpec(workPath), terms, limit, parseFile, options);
}
