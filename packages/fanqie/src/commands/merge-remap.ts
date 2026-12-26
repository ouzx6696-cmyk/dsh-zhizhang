import { AppError } from "@zhizhang/core/errors";
import type {
  Bible,
  BibleOp,
  ChapterRecord,
  Evidence,
  FactScope,
  PendingItem,
  Provenance,
  StateEntry,
  Thread,
} from "../bible/types.js";
import { chapterPositionFromId, type ChapterFrontMatter } from "../domain/chapter.js";
import type { BookAct, BookVolume, ChapterOutlineItem } from "../domain/plan-schemas.js";
import type { ChapterRowView } from "../view/snapshot.js";

export function resolvePublishedPosition(
  publishedThrough: string | undefined,
  rows: readonly ChapterRowView[],
): number | null {
  const pub = publishedThrough?.trim();
  if (!pub) return null;
  const exact = rows.find((r) => r.id === pub);
  if (exact && exact.position > 0) return exact.position;
  const pos = chapterPositionFromId(pub);
  return pos > 0 ? pos : null;
}

export function formatRenamedChapterId(templateId: string, nextPos: number): string {
  const match = /^(.*?)(\d+)([^0-9]*)$/.exec(templateId);
  if (!match) return `ch-${String(nextPos).padStart(3, "0")}`;
  const [, prefix, digits, suffix] = match;
  return `${prefix}${String(nextPos).padStart(digits.length, "0")}${suffix}`;
}

export function remapRange(
  start: number,
  end: number,
  firstPos: number,
  lastPos: number,
  delta: number,
  renumber: boolean,
): { startChapter: number; endChapter: number; collapsed: boolean } {
  const mapPos = (pos: number): number =>
    pos >= firstPos && pos <= lastPos ? firstPos : renumber && pos > lastPos ? pos - delta : pos;

  if (start > firstPos && start <= lastPos) {
    if (end <= lastPos) {
      return { startChapter: firstPos, endChapter: firstPos, collapsed: true };
    }
    const nextStart = renumber ? firstPos + 1 : lastPos + 1;
    const nextEnd = Math.max(nextStart, mapPos(end));
    return { startChapter: nextStart, endChapter: nextEnd, collapsed: false };
  }
  const nextStart = mapPos(start);
  const nextEnd = Math.max(nextStart, mapPos(end));
  return { startChapter: nextStart, endChapter: nextEnd, collapsed: false };
}

export function remapVolumes(
  volumes: readonly BookVolume[],
  firstPos: number,
  lastPos: number,
  delta: number,
  renumber: boolean,
): BookVolume[] {
  const out: BookVolume[] = [];
  for (const vol of volumes) {
    const r = remapRange(vol.startChapter, vol.endChapter, firstPos, lastPos, delta, renumber);
    if (r.collapsed) continue;
    let nextActs: BookAct[] | undefined;
    if (vol.acts) {
      nextActs = [];
      for (const act of vol.acts) {
        if (act.startChapter !== undefined && act.endChapter !== undefined) {
          const ar = remapRange(
            act.startChapter,
            act.endChapter,
            firstPos,
            lastPos,
            delta,
            renumber,
          );
          if (ar.collapsed) continue;
          nextActs.push({
            ...act,
            startChapter: ar.startChapter,
            endChapter: ar.endChapter,
          });
        } else {
          const aStart =
            act.startChapter !== undefined
              ? remapRange(act.startChapter, act.startChapter, firstPos, lastPos, delta, renumber)
                  .startChapter
              : undefined;
          const aEnd =
            act.endChapter !== undefined
              ? Math.max(
                  aStart ?? 1,
                  remapRange(act.endChapter, act.endChapter, firstPos, lastPos, delta, renumber)
                    .endChapter,
                )
              : undefined;
          nextActs.push({
            ...act,
            ...(aStart !== undefined ? { startChapter: aStart } : {}),
            ...(aEnd !== undefined ? { endChapter: aEnd } : {}),
          });
        }
      }
    }
    out.push({
      ...vol,
      startChapter: r.startChapter,
      endChapter: r.endChapter,
      ...(nextActs ? { acts: nextActs } : {}),
    });
  }
  return out;
}

export function foldMergedOutlines(
  outlines: readonly ChapterOutlineItem[],
  firstPos: number,
  lastPos: number,
  mapPos: (pos: number) => number,
): ChapterOutlineItem[] {
  if (new Set(outlines.map((item) => item.position)).size !== outlines.length)
    throw new AppError("storage.conflict", "章纲包含重复章号，请先核对");
  const mergedGroup = outlines
    .filter((item) => item.position >= firstPos && item.position <= lastPos)
    .sort((a, b) => a.position - b.position);
  const folded = new Map<number, ChapterOutlineItem>();
  if (mergedGroup.length > 0) {
    const first = mergedGroup[0];
    const last = mergedGroup[mergedGroup.length - 1];
    const entities = Array.from(
      new Set(mergedGroup.flatMap((m) => m.involvedEntities ?? [])),
    ).slice(0, 20);
    const threads = Array.from(new Set(mergedGroup.flatMap((m) => m.payoffThreads ?? []))).slice(
      0,
      12,
    );
    const synopses = mergedGroup.map((m) => m.synopsis.trim()).filter(Boolean);
    const promises = mergedGroup.filter(
      (row) => row.promiseChoice || row.promiseConsequence || row.deferUntil || row.deferReason,
    );
    const promise = promises[0];
    if (promises.length > 1 || (promise?.deferUntil && mapPos(promise.deferUntil) <= firstPos))
      throw new AppError(
        "storage.conflict",
        "合章会折叠多项承诺或将延期压入本章。请先在章纲合并承诺并明确未来回收章号，再重试。",
        { positions: promises.map((row) => row.position) },
      );
    folded.set(firstPos, {
      ...first,
      position: firstPos,
      ...(promise
        ? {
            promiseChoice: promise.promiseChoice,
            promiseConsequence: promise.promiseConsequence,
            deferUntil: promise.deferUntil ? mapPos(promise.deferUntil) : undefined,
            deferReason: promise.deferReason,
          }
        : {}),
      synopsis: synopses.join(" / ") || first.synopsis,
      hook: last.hook || first.hook,
      ...(entities.length > 0 ? { involvedEntities: entities } : {}),
      ...(threads.length > 0 ? { payoffThreads: threads } : {}),
    });
  }
  for (const item of outlines) {
    if (item.position >= firstPos && item.position <= lastPos) continue;
    const nextPos = mapPos(item.position);
    if (folded.has(nextPos)) throw new AppError("storage.conflict", "合章后章纲位置冲突，请先核对");
    folded.set(nextPos, {
      ...item,
      position: nextPos,
      ...(item.deferUntil ? { deferUntil: mapPos(item.deferUntil) } : {}),
    });
  }
  return [...folded.values()].sort((a, b) => a.position - b.position);
}

export function mergeChapterFrontMatter(
  docs: ReadonlyArray<{ meta: ChapterFrontMatter }>,
  keptId: string,
  nextTitle: string,
  nextRevision: string,
): ChapterFrontMatter {
  const base = { ...docs[0].meta };
  delete base.review;
  delete base.finalizedAt;

  const mergedOutline: Record<string, string> = {};
  for (const d of docs) {
    if (d.meta.outline) Object.assign(mergedOutline, d.meta.outline);
  }
  const mergedScenes = Array.from(
    new Set(docs.flatMap((d) => d.meta.scenes ?? []).filter(Boolean)),
  );

  return {
    ...base,
    id: keptId,
    title: nextTitle,
    status: "drafted",
    editorPass: false,
    revision: nextRevision,
    ...(Object.keys(mergedOutline).length > 0 ? { outline: mergedOutline } : {}),
    ...(mergedScenes.length > 0 ? { scenes: mergedScenes } : {}),
  };
}

function mapScope<T extends FactScope>(fact: T, mapPos: (pos: number) => number): T {
  return {
    ...fact,
    ...(fact.validFrom !== undefined ? { validFrom: mapPos(fact.validFrom) } : {}),
    ...(fact.validUntil !== undefined ? { validUntil: mapPos(fact.validUntil) } : {}),
  };
}

function mapEntity(e: Bible["entities"][number], mapPos: (pos: number) => number) {
  return {
    ...mapScope(e, mapPos),
    provenance: mapProv(e.provenance, mapPos),
    ...(e.revealAt !== undefined ? { revealAt: mapPos(e.revealAt) } : {}),
  };
}

function mapProv(p: Provenance, mapPos: (pos: number) => number): Provenance {
  return p.chapter !== undefined ? { ...p, chapter: mapPos(p.chapter) } : p;
}

function mapEvidence(
  ev: Evidence | undefined,
  mapPos: (pos: number) => number,
): Evidence | undefined {
  return ev ? { ...ev, chapter: mapPos(ev.chapter) } : undefined;
}

function mapStateEntry(s: StateEntry, mapPos: (pos: number) => number): StateEntry {
  const ev = mapEvidence(s.evidence, mapPos);
  return {
    ...mapScope(s, mapPos),
    since: mapPos(s.since),
    ...(s.until !== undefined ? { until: mapPos(s.until) } : {}),
    ...(ev ? { evidence: ev } : {}),
    provenance: mapProv(s.provenance, mapPos),
  };
}

function mapThread(t: Thread, mapPos: (pos: number) => number): Thread {
  return {
    ...mapScope(t, mapPos),
    opened: mapPos(t.opened),
    ...(t.plannedPayoff !== undefined ? { plannedPayoff: mapPos(t.plannedPayoff) } : {}),
    ...(t.closedAt !== undefined ? { closedAt: mapPos(t.closedAt) } : {}),
    beats: t.beats.map((b) => {
      const ev = mapEvidence(b.evidence, mapPos);
      return { ...b, chapter: mapPos(b.chapter), ...(ev ? { evidence: ev } : {}) };
    }),
  };
}

function mapBibleOp(
  op: BibleOp,
  mapPos: (pos: number) => number,
  idMap: ReadonlyMap<string, string>,
  keptChapterId: string,
  firstPos: number,
  lastPos: number,
): BibleOp {
  switch (op.type) {
    case "entity.upsert":
      return {
        type: "entity.upsert",
        entity: mapEntity(op.entity, mapPos),
      };
    case "state.add":
      return { type: "state.add", entry: mapStateEntry(op.entry, mapPos) };
    case "thread.upsert":
      return { type: "thread.upsert", thread: mapThread(op.thread, mapPos) };
    case "knowledge.set": {
      const ev = mapEvidence(op.row.evidence, mapPos);
      return {
        type: "knowledge.set",
        row: {
          ...mapScope(op.row, mapPos),
          since: mapPos(op.row.since),
          ...(ev ? { evidence: ev } : {}),
        },
      };
    }
    case "chapter.record": {
      const inRange = op.record.position >= firstPos && op.record.position <= lastPos;
      return {
        type: "chapter.record",
        record: {
          ...mapScope(op.record, mapPos),
          position: mapPos(op.record.position),
          chapter: inRange ? keptChapterId : (idMap.get(op.record.chapter) ?? op.record.chapter),
        },
      };
    }
    case "rollup.upsert": {
      const r = op.rollup;
      const start = mapPos(r.startChapter);
      return {
        type: "rollup.upsert",
        rollup: {
          ...mapScope(r, mapPos),
          startChapter: start,
          endChapter: Math.max(start, mapPos(r.endChapter)),
          provenance: mapProv(r.provenance, mapPos),
        },
      };
    }
    case "hot_state.set":
      return {
        type: "hot_state.set",
        hotState: {
          ...mapScope(op.hotState, mapPos),
          asOfChapter: mapPos(op.hotState.asOfChapter),
        },
      };
    case "style.voice_sample":
      return op.source
        ? { ...op, source: { ...op.source, chapter: mapPos(op.source.chapter) } }
        : op;
  }
}

function foldChapterRecords(
  chapters: readonly ChapterRecord[],
  mapPos: (pos: number) => number,
  idMap: ReadonlyMap<string, string>,
  keptChapterId: string,
  firstPos: number,
  lastPos: number,
): ChapterRecord[] {
  const merged = chapters
    .filter((c) => c.position >= firstPos && c.position <= lastPos)
    .sort((a, b) => a.position - b.position);
  const out: ChapterRecord[] = [];
  if (merged.length > 0) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    out.push({
      ...mapScope(first, mapPos),
      position: firstPos,
      chapter: keptChapterId,
      summary:
        merged
          .map((c) => c.summary.trim())
          .filter(Boolean)
          .join(" / ") || first.summary,
      handoff: last.handoff,
      hook: last.hook || first.hook,
      emotion: last.emotion || first.emotion,
    });
  }
  for (const item of chapters) {
    if (item.position >= firstPos && item.position <= lastPos) continue;
    out.push({
      ...mapScope(item, mapPos),
      position: mapPos(item.position),
      chapter: idMap.get(item.chapter) ?? item.chapter,
    });
  }
  return out.sort((a, b) => a.position - b.position);
}

export function remapChapterRefMap(
  bible: Bible,
  mapPos: (pos: number) => number,
  idMap: ReadonlyMap<string, string>,
  keptChapterId: string,
  firstPos: number,
  lastPos: number,
): Bible {
  const mapPending = (item: PendingItem): PendingItem => {
    const ev = mapEvidence(item.evidence, mapPos);
    return {
      ...item,
      ...(ev ? { evidence: ev } : {}),
      op: mapBibleOp(item.op, mapPos, idMap, keptChapterId, firstPos, lastPos),
    };
  };

  return {
    ...bible,
    entities: bible.entities.map((e) => mapEntity(e, mapPos)),
    style: bible.style.nativeSamples
      ? {
          ...bible.style,
          nativeSamples: bible.style.nativeSamples.map((s) => ({
            ...s,
            chapter: mapPos(s.chapter),
          })),
        }
      : bible.style,
    states: bible.states.map((s) => mapStateEntry(s, mapPos)),
    threads: bible.threads.map((t) => mapThread(t, mapPos)),
    knowledge: bible.knowledge.map((k) => {
      const ev = mapEvidence(k.evidence, mapPos);
      return { ...mapScope(k, mapPos), since: mapPos(k.since), ...(ev ? { evidence: ev } : {}) };
    }),
    chapters: foldChapterRecords(bible.chapters, mapPos, idMap, keptChapterId, firstPos, lastPos),
    ...(bible.rollups
      ? {
          rollups: bible.rollups.map((r) => {
            const start = mapPos(r.startChapter);
            return {
              ...mapScope(r, mapPos),
              startChapter: start,
              endChapter: Math.max(start, mapPos(r.endChapter)),
              provenance: mapProv(r.provenance, mapPos),
            };
          }),
        }
      : {}),
    ...(bible.hotState
      ? {
          hotState: {
            ...mapScope(bible.hotState, mapPos),
            asOfChapter: mapPos(bible.hotState.asOfChapter),
          },
        }
      : {}),
    pending: bible.pending.map(mapPending),
  };
}

export function scanOverflowRefs(
  texts: readonly string[],
  maxValidPos: number,
  removedIds: readonly string[],
): string[] {
  const hits = new Set<string>();
  const removedSet = new Set(removedIds);
  for (const text of texts) {
    for (const m of text.matchAll(/第\s*(\d+)\s*章/g)) {
      const pos = Number.parseInt(m[1], 10);
      if (pos > maxValidPos) hits.add(m[0].replace(/\s+/g, ""));
    }
    for (const id of removedSet) {
      if (text.includes(id)) hits.add(id);
    }
  }
  return [...hits].slice(0, 30);
}
