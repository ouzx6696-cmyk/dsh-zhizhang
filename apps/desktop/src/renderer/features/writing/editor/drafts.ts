/**
 * 未保存源码草稿的浏览器本地暂存（localStorage），防止意外关闭丢失。
 */
const PREFIX = "zhizhang:draft:";
const WORK_PARTS = 3;

export interface DraftEntry {
  title?: string;
  cursor?: number;
  text: string;
  savedAt: number;
  baseRevision: string;
}

function draftKey(parts: readonly (string | undefined)[]): string {
  return PREFIX + JSON.stringify(parts);
}

/** The draft of one slot ("official" or a candidate id) of a novel chapter. */
export function chapterDraftKey({
  base,
  work,
  chapter,
  slot,
}: {
  base?: string;
  work: string;
  chapter: string;
  slot: string;
}): string {
  return draftKey(["fanqie", base, work, chapter, slot]);
}

/** The draft of a Toutiao article's working text. */
export function articleDraftKey({ root, id }: { root: string; id: string }): string {
  return draftKey(["toutiao", root, id]);
}

function parseStored(raw: string): DraftEntry | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (!value || typeof value !== "object") return null;
  const text = "text" in value ? value.text : undefined;
  const savedAt = "savedAt" in value ? value.savedAt : undefined;
  const baseRevision = "baseRevision" in value ? value.baseRevision : undefined;
  if (
    typeof text === "string" &&
    typeof savedAt === "number" &&
    Number.isFinite(savedAt) &&
    "baseRevision" in value
  ) {
    return {
      text,
      savedAt,
      ...("title" in value && typeof value.title === "string" ? { title: value.title } : {}),
      ...("cursor" in value &&
      typeof value.cursor === "number" &&
      Number.isSafeInteger(value.cursor)
        ? { cursor: Math.max(0, Math.min(text.length, value.cursor)) }
        : {}),
      baseRevision: typeof baseRevision === "string" ? baseRevision : "",
    };
  }
  return null;
}

function keyParts(key: string): unknown[] | null {
  try {
    const parts: unknown = JSON.parse(key.slice(PREFIX.length));
    return Array.isArray(parts) ? parts : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The stored draft in browser localStorage, or null; an unreadable entry is removed. */
export function readDraft(key: string): DraftEntry | null {
  const raw = window.localStorage.getItem(key);
  if (raw == null) return null;
  const draft = parseStored(raw);
  if (draft) return draft;
  window.localStorage.removeItem(key);
  return null;
}

/** Stores draft in browser localStorage and returns the saved timestamp. */
export function writeDraft(
  key: string,
  text: string,
  baseRevision: string,
  now: () => number = Date.now,
  extra?: Pick<DraftEntry, "title" | "cursor">,
): number {
  const savedAt = now();
  window.localStorage.setItem(
    key,
    JSON.stringify({ text, savedAt, baseRevision, title: extra?.title, cursor: extra?.cursor }),
  );
  return savedAt;
}

export function clearDraft(key: string): void {
  window.localStorage.removeItem(key);
}

function storedDraftKeys(): string[] {
  const storage = window.localStorage;
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  return keys;
}

/** Drafts of every other work, offered for clearing when storage is full. */
export function otherDraftKeys(key: string): string[] {
  const current = keyParts(key);
  const work = JSON.stringify((current ?? []).slice(0, WORK_PARTS));
  return storedDraftKeys().filter((other) => {
    const parts = keyParts(other);
    return parts !== null && JSON.stringify(parts.slice(0, WORK_PARTS)) !== work;
  });
}
