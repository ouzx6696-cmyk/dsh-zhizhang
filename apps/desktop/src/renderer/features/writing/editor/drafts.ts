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

/** Each mount gets its own slot. A duplicated browser tab may inherit sessionStorage,
 * so a session id alone must never be the storage key or an authority to overwrite. */
export function editorSlot(key: string) {
  return (
    key +
    ":instance:" +
    Array.from(crypto.getRandomValues(new Uint32Array(4)), (v) =>
      v.toString(16).padStart(8, "0"),
    ).join("")
  );
}
export type RecoveryDraft = DraftEntry & { slot: string; own: boolean };
const previousKey = (key: string) => "zhizhang:previous:" + key;
export function rememberSlot(key: string, slot: string) {
  try {
    window.sessionStorage.setItem(previousKey(key), slot);
  } catch {
    /* sessionStorage is optional */
  }
}
export function recoveries(key: string, initial: string, title?: string) {
  let previous: string | null = null;
  try {
    previous = window.sessionStorage.getItem(previousKey(key));
  } catch {
    /* available drafts still recoverable */
  }
  const drafts: RecoveryDraft[] = [];
  for (const slot of storedDraftKeys()) {
    if (slot !== key && !slot.startsWith(key + ":instance:")) continue;
    const raw = window.localStorage.getItem(slot);
    const draft = raw === null ? null : parseStored(raw);
    if (draft && (draft.text !== initial || (draft.title !== undefined && draft.title !== title)))
      drafts.push({ ...draft, slot, own: slot === previous || slot === key });
  }
  return drafts.sort((a, b) => Number(b.own) - Number(a.own) || b.savedAt - a.savedAt);
}

/**
 * 清理已恢复或明确丢弃的暂存槽。
 * 默认仅清理本窗口自有槽（own=true）；若作者明确确认清理其他已关闭/崩溃窗口留下的孤儿槽（force=true），
 * 仍严格逐字段比对快照字节，避免误删仍在编辑中的活标签新写入。
 */
export function releaseRecovered(draft: RecoveryDraft | null, force = false) {
  if (!draft || (!draft.own && !force)) return;
  const current = readDraft(draft.slot);
  if (
    current &&
    current.savedAt === draft.savedAt &&
    current.baseRevision === draft.baseRevision &&
    current.title === draft.title &&
    current.text === draft.text
  )
    clearDraft(draft.slot);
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
