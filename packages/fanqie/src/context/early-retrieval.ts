import { searchChapterIndex } from "../storage/chapter-index.js";
import type { Bible, BibleView, EntityHit } from "../bible/types.js";
import { listChapters, parseChapterForIndex, readChapter } from "../commands/chapter.js";
import { chapterPositionFromId } from "../domain/chapter.js";
import type { EarlyChapterDoc } from "./retrieval.js";

const DEFAULT_EARLY_WINDOW = 10;
const DEFAULT_MAX_EARLY_DOCS = 8;

function collectSearchTerms(opts: {
  hits: readonly EntityHit[];
  extraTerms: readonly string[];
  outlineText: string;
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length < 2 || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  for (const h of opts.hits) {
    if (h.count > 0) push(h.entity.name);
  }
  for (const term of opts.extraTerms) push(term);
  const cjkRuns = opts.outlineText.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
  for (const run of cjkRuns) {
    if (out.length >= 8) break;
    push(run);
  }
  return out.slice(0, 8);
}

/** 从本地 SQLite FTS5 索引及远期伏笔关联章按需拉取早期章节正文，激活 L5 远期检索。 */
export async function loadEarlyChaptersForContext(opts: {
  workPath: string;
  position: number;
  boundary?: number;
  bible: Bible;
  view: BibleView;
  hits: readonly EntityHit[];
  extraTerms: readonly string[];
  outlineText: string;
  maxChapters?: number;
  readonly?: boolean;
  indexAlreadySynced?: boolean;
  existingRows?: readonly { id: string; position: number }[];
}): Promise<EarlyChapterDoc[]> {
  const cutoff = Math.min(
    opts.position - DEFAULT_EARLY_WINDOW,
    (opts.boundary ?? opts.position) + 1,
  );
  if (cutoff <= 1) return [];
  const maxChapters = opts.maxChapters ?? DEFAULT_MAX_EARLY_DOCS;
  const readonlyOpts = opts.readonly ? { readonly: true } : undefined;

  const rows =
    opts.existingRows ?? (await listChapters(opts.workPath, readonlyOpts).catch(() => []));
  const posById = new Map<string, number>();
  const summaryById = new Map<string, string>();
  const summaryByPos = new Map<number, string>();
  const idByPos = new Map<number, string>();
  for (const row of rows) {
    posById.set(row.id, row.position);
    if (row.position >= 1 && row.position < cutoff) idByPos.set(row.position, row.id);
  }
  for (const ch of opts.bible.chapters) {
    if (posById.get(ch.chapter) !== ch.position) continue;
    if (ch.position >= 1 && ch.position < cutoff) {
      summaryById.set(ch.chapter, ch.summary);
      summaryByPos.set(ch.position, ch.summary);
      if (!idByPos.has(ch.position)) idByPos.set(ch.position, ch.chapter);
    }
  }
  const positionOfId = (id: string): number => {
    const mapped = posById.get(id);
    if (mapped !== undefined) return mapped;
    return chapterPositionFromId(id);
  };

  const terms = collectSearchTerms(opts);
  const candidateIds: string[] = [];
  const seenIds = new Set<string>();
  const addId = (id: string) => {
    if (!id || seenIds.has(id) || positionOfId(id) < 1) return;
    seenIds.add(id);
    candidateIds.push(id);
  };

  if (terms.length > 0) {
    const ftsIds = await searchChapterIndex(opts.workPath, terms, 16, parseChapterForIndex, {
      ...(readonlyOpts ?? {}),
      beforePosition: cutoff,
      indexAlreadySynced: opts.indexAlreadySynced === true,
    }).catch(() => null);
    if (ftsIds) {
      for (const id of ftsIds) {
        const pos = positionOfId(id);
        if (pos >= 1 && pos < cutoff) addId(id);
      }
    }
  }

  const termHay = terms.join("\n");
  for (const thread of opts.view.threads) {
    if (candidateIds.length >= maxChapters + 3) break;
    const matchThread =
      terms.some((t) => thread.title.includes(t)) ||
      (thread.title.length >= 2 && termHay.includes(thread.title));
    if (!matchThread) continue;
    for (const pos of [thread.opened, ...thread.beats.map((b) => b.chapter)]) {
      if (pos >= 1 && pos < cutoff) {
        const id = idByPos.get(pos) ?? `ch-${String(pos).padStart(3, "0")}`;
        addId(id);
      }
    }
  }

  if (candidateIds.length === 0) return [];
  const picked = candidateIds.slice(0, maxChapters);
  const loaded = await Promise.all(
    picked.map(async (id): Promise<EarlyChapterDoc | undefined> => {
      const doc = await readChapter(opts.workPath, id).catch(() => undefined);
      if (!doc || !doc.body.trim()) return undefined;
      const pos = positionOfId(id);
      if (pos < 1 || pos >= cutoff) return undefined;
      return {
        chapter: id,
        position: pos,
        summary: summaryById.get(id) ?? summaryByPos.get(pos) ?? (doc.meta.title || id),
        body: doc.body,
        revision: doc.meta.revision,
      };
    }),
  );
  return loaded.filter((d): d is EarlyChapterDoc => d !== undefined);
}
