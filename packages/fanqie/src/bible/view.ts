import { appliesAt } from "./scope.js";
import type {
  Bible,
  BibleOp,
  BibleView,
  Entity,
  EntityHit,
  KnowledgeRow,
  MemoryRollup,
  SettlementKind,
  StateEntry,
  Thread,
} from "./types.js";

export {
  assessHotStateHealth,
  hotStateAsOf,
  seamTimeJumpWarning,
  type HotStateHealth,
} from "./hot-state.js";

export type BibleSection =
  "entities" | "states" | "threads" | "knowledge" | "chapters" | "rollups" | "hotState" | "style";

export function mergeUniqueStrings(base: readonly string[], extra: readonly string[]): string[] {
  return [...new Set([...base, ...extra].map((item) => item.trim()).filter(Boolean))];
}

function isThreadOpenAt(thread: Thread, position: number): boolean {
  if (thread.opened > position || !appliesAt(thread, position)) return false;
  let payChapter: number | undefined;
  for (const beat of thread.beats) {
    if (beat.kind === "pay" && (payChapter === undefined || beat.chapter < payChapter)) {
      payChapter = beat.chapter;
    }
  }
  if (payChapter !== undefined) return position < payChapter;
  if (thread.closedAt !== undefined) return position < thread.closedAt;
  return thread.status === "open";
}

function normalizeStatesAt(states: readonly StateEntry[], position: number): StateEntry[] {
  const active = states.filter(
    (s) =>
      appliesAt(s, position) &&
      s.since <= position &&
      (s.until === undefined || position < s.until) &&
      (s.evidence?.chapter ?? 0) <= position &&
      (s.provenance.source !== "ledger" || (s.provenance.chapter ?? 0) <= position),
  );
  const replaceWinners = new Map<string, { entry: StateEntry; index: number }>();
  const addSeen = new Set<string>();
  const addItems: Array<{ entry: StateEntry; index: number }> = [];

  for (let i = 0; i < active.length; i++) {
    const entry = active[i];
    if (entry.mode === "add") {
      const addKey = `${entry.entity}\0${entry.field}\0${entry.value}`;
      if (!addSeen.has(addKey)) {
        addSeen.add(addKey);
        addItems.push({ entry, index: i });
      }
      continue;
    }
    const key = `${entry.entity}\0${entry.field}`;
    const prev = replaceWinners.get(key);
    if (!prev) {
      replaceWinners.set(key, { entry, index: i });
      continue;
    }
    const newerChapter = entry.since > prev.entry.since;
    const sameChapterBetterStatus =
      entry.since === prev.entry.since &&
      (entry.status === "confirmed" && prev.entry.status !== "confirmed"
        ? true
        : entry.status === prev.entry.status);
    if (newerChapter || sameChapterBetterStatus) {
      replaceWinners.set(key, { entry, index: i });
    }
  }

  return [...replaceWinners.values(), ...addItems]
    .sort((a, b) => a.index - b.index)
    .map((item) => item.entry);
}

function normalizeKnowledgeAt(
  knowledge: readonly KnowledgeRow[],
  position: number,
): KnowledgeRow[] {
  const latest = new Map<string, { row: KnowledgeRow; index: number }>();
  for (let i = 0; i < knowledge.length; i++) {
    const row = knowledge[i];
    if (
      !appliesAt(row, position) ||
      row.since > position ||
      (row.evidence?.chapter ?? 0) > position
    )
      continue;
    const key = `${row.holder}\0${row.fact}`;
    const prev = latest.get(key);
    if (!prev || row.since >= prev.row.since) {
      latest.set(key, { row, index: i });
    }
  }
  return [...latest.values()].sort((a, b) => a.index - b.index).map((item) => item.row);
}

function activeRollupsBefore(rollups: readonly MemoryRollup[], position: number): MemoryRollup[] {
  return rollups
    .filter((r) => r.endChapter < position && appliesAt(r, position))
    .sort(
      (a, b) =>
        a.startChapter - b.startChapter || a.endChapter - b.endChapter || a.id.localeCompare(b.id),
    );
}

export function asOfBible(bible: Bible, position: number): BibleView {
  return {
    position,
    entities: bible.entities
      .filter(
        (e) =>
          appliesAt(e, position) &&
          (e.provenance.source !== "ledger" ||
            e.provenance.chapter === undefined ||
            e.provenance.chapter <= position),
      )
      .map((e) => {
        if (e.hiddenCard === undefined || (e.revealAt !== undefined && e.revealAt <= position))
          return e;
        const visible = { ...e };
        delete visible.hiddenCard;
        return visible;
      }),
    states: normalizeStatesAt(bible.states, position),
    threads: bible.threads
      .filter((t) => isThreadOpenAt(t, position))
      .map((t) => ({
        ...t,
        status: "open",
        closedAt: undefined,
        beats: t.beats.filter(
          (b) => b.chapter <= position && (b.evidence?.chapter ?? 0) <= position,
        ),
      })),
    knowledge: normalizeKnowledgeAt(bible.knowledge, position),
    rollups: activeRollupsBefore(bible.rollups ?? [], position),
  };
}

export function matchBibleEntities(view: BibleView, texts: string[]): EntityHit[] {
  const corpus = texts.join("\n");
  const corpusLower = corpus.toLowerCase();
  const exactTokenSet = new Set(
    texts
      .flatMap((t) => t.split(/[\s,，、；;：:（）()【】[\]「」『』《》\n]+/))
      .map((tok) => tok.trim().toLowerCase())
      .filter(Boolean),
  );
  const hits: EntityHit[] = [];
  for (const entity of view.entities) {
    const terms = [entity.name, ...entity.aliases]
      .map((t) => t.trim())
      .filter((t) => t.length > 0)
      .sort((a, b) => b.length - a.length);
    let count = 0;
    let firstIndex = Number.MAX_SAFE_INTEGER;
    let matchedTerm = "";
    const hay = entity.matchCase ? corpus : corpusLower;

    for (const term of terms) {
      const needle = entity.matchCase ? term : term.toLowerCase();
      // Single-char terms only match exact standalone tokens to prevent substring false positives
      if (needle.length < 2) {
        if (exactTokenSet.has(term.toLowerCase())) {
          count += 1;
          const idx = hay.indexOf(needle);
          if (idx !== -1 && idx < firstIndex) {
            firstIndex = idx;
            matchedTerm = term;
          } else if (!matchedTerm) {
            matchedTerm = term;
          }
        }
        continue;
      }
      let pos = hay.indexOf(needle);
      while (pos !== -1) {
        count += 1;
        if (pos < firstIndex) {
          firstIndex = pos;
          matchedTerm = term;
        }
        pos = hay.indexOf(needle, pos + needle.length);
      }
    }
    if (count > 0 || entity.global) {
      hits.push({
        entity,
        count,
        firstIndex: count > 0 ? firstIndex : Number.MAX_SAFE_INTEGER,
        matchedTerm: matchedTerm || entity.name,
      });
    }
  }
  return hits.sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex);
}

export function expandRelatedHits(
  view: BibleView,
  hits: readonly EntityHit[],
  maxExtra = 4,
): EntityHit[] {
  if (maxExtra <= 0 || hits.length === 0) return [...hits];
  const present = new Set(hits.map((h) => h.entity.id));
  const lookup = new Map<string, Entity>();
  for (const entity of view.entities) {
    lookup.set(entity.id, entity);
    if (entity.name.trim()) lookup.set(entity.name.trim().toLowerCase(), entity);
    for (const alias of entity.aliases) {
      const key = alias.trim().toLowerCase();
      if (key && !lookup.has(key)) lookup.set(key, entity);
    }
  }

  const extras: EntityHit[] = [];
  for (const hit of hits) {
    if (hit.count <= 0) continue;
    for (const ref of hit.entity.related ?? []) {
      if (extras.length >= maxExtra) break;
      const trimmed = ref.trim();
      if (!trimmed) continue;
      const target = lookup.get(trimmed) ?? lookup.get(trimmed.toLowerCase());
      if (!target || present.has(target.id)) continue;
      present.add(target.id);
      extras.push({
        entity: target,
        count: 0,
        firstIndex: Number.MAX_SAFE_INTEGER,
        matchedTerm: target.name,
        related: true,
        relationReason: `关联自 ${hit.entity.name}`,
      });
    }
    if (extras.length >= maxExtra) break;
  }

  return [...hits, ...extras];
}

function mergeEntitySummary(prevSummary: string, nextSummary: string): string {
  const a = prevSummary.trim();
  const b = nextSummary.trim();
  if (!b) return a;
  if (!a || a === b || b.includes(a)) return b;
  if (a.includes(b)) return a;
  return `${a}；${b}`;
}

export function applyBibleOp(bible: Bible, op: BibleOp, settlement?: SettlementKind): BibleSection {
  if (op.type === "entity.upsert") {
    const idx = bible.entities.findIndex((e) => e.id === op.entity.id);
    if (idx === -1) {
      bible.entities.push(op.entity);
    } else if (op.entity.provenance.source === "author" && settlement === undefined) {
      const prev = bible.entities[idx];
      const voiceAnchor = op.entity.voiceAnchor?.trim();
      const nextEntity: Entity = {
        ...prev,
        ...op.entity,
        aliases: mergeUniqueStrings([], op.entity.aliases),
        locked: mergeUniqueStrings([], op.entity.locked),
        related: mergeUniqueStrings([], op.entity.related ?? []),
        summary: op.entity.summary.trim(),
        provenance: op.entity.provenance,
      };
      if (voiceAnchor) nextEntity.voiceAnchor = voiceAnchor;
      else delete nextEntity.voiceAnchor;
      bible.entities[idx] = nextEntity;
    } else {
      const prev = bible.entities[idx];
      const keepPrevProvenance =
        prev.provenance.source !== "ledger" ||
        (op.entity.provenance.source === "ledger" &&
          (prev.provenance.chapter ?? Number.MAX_SAFE_INTEGER) <=
            (op.entity.provenance.chapter ?? Number.MAX_SAFE_INTEGER));
      const summary =
        settlement === "update_profile"
          ? mergeEntitySummary(prev.summary, op.entity.summary)
          : op.entity.summary || prev.summary;
      const voiceAnchor = op.entity.voiceAnchor?.trim() || prev.voiceAnchor;
      bible.entities[idx] = {
        ...prev,
        ...op.entity,
        aliases: mergeUniqueStrings(prev.aliases, op.entity.aliases),
        locked: mergeUniqueStrings(prev.locked, op.entity.locked),
        related: mergeUniqueStrings(prev.related ?? [], op.entity.related ?? []),
        summary,
        ...(voiceAnchor ? { voiceAnchor } : {}),
        provenance: keepPrevProvenance ? prev.provenance : op.entity.provenance,
      };
    }
    return "entities";
  }

  if (op.type === "state.add") {
    const confirmedStatus: "confirmed" = "confirmed";
    const nextEntry =
      settlement === "settle_long_term" ||
      settlement === "resolve_short_term" ||
      settlement === "update_profile"
        ? { ...op.entry, status: confirmedStatus }
        : op.entry;
    if (
      nextEntry.mode === "replace" &&
      appliesAt(nextEntry, nextEntry.since) &&
      nextEntry.validUntil === undefined
    ) {
      for (const existing of bible.states) {
        if (
          existing.entity === nextEntry.entity &&
          existing.field === nextEntry.field &&
          existing.mode === "replace" &&
          existing.until === undefined &&
          existing.since <= nextEntry.since
        ) {
          existing.until = nextEntry.since;
        }
      }
    }
    bible.states.push(nextEntry);
    return "states";
  }

  if (op.type === "thread.upsert") {
    const idx = bible.threads.findIndex((t) => t.id === op.thread.id);
    const resolvedStatus =
      settlement === "resolve_short_term"
        ? "paid"
        : settlement === "settle_long_term" && op.thread.status !== "dropped"
          ? "open"
          : op.thread.status;
    const baseThread = { ...op.thread, status: resolvedStatus };
    if (idx === -1) {
      const hasPayBeat = baseThread.beats.some((b) => b.kind === "pay");
      const closedAt =
        resolvedStatus !== "open" && !hasPayBeat && baseThread.closedAt === undefined
          ? Math.max(baseThread.opened, ...baseThread.beats.map((b) => b.chapter))
          : baseThread.closedAt;
      bible.threads.push(closedAt !== undefined ? { ...baseThread, closedAt } : baseThread);
    } else {
      const prev = bible.threads[idx];
      const reopening = prev.status !== "open" && resolvedStatus === "open";
      const prevBeats = reopening ? prev.beats.filter((b) => b.kind !== "pay") : prev.beats;
      const existingBeatKeys = new Set(prevBeats.map((b) => `${b.chapter}:${b.kind}:${b.note}`));
      const extraBeats = baseThread.beats.filter(
        (b) =>
          (!reopening || b.kind !== "pay") &&
          !existingBeatKeys.has(`${b.chapter}:${b.kind}:${b.note}`),
      );
      const mergedBeats = [...prevBeats, ...extraBeats];
      const hasPayBeat = mergedBeats.some((b) => b.kind === "pay");
      const closedAt =
        resolvedStatus !== "open" && !hasPayBeat
          ? (baseThread.closedAt ??
            prev.closedAt ??
            Math.max(
              Math.min(prev.opened, baseThread.opened),
              ...mergedBeats.map((b) => b.chapter),
            ))
          : undefined;
      bible.threads[idx] = {
        ...prev,
        ...baseThread,
        opened: Math.min(prev.opened, baseThread.opened),
        beats: mergedBeats,
        ...(closedAt !== undefined ? { closedAt } : { closedAt: undefined }),
      };
    }
    return "threads";
  }

  if (op.type === "knowledge.set") {
    const idx = bible.knowledge.findIndex((k) => k.id === op.row.id);
    if (idx === -1) bible.knowledge.push(op.row);
    else bible.knowledge[idx] = op.row;
    return "knowledge";
  }

  if (op.type === "rollup.upsert") {
    const list = [...(bible.rollups ?? [])];
    const idx = list.findIndex((r) => r.id === op.rollup.id);
    if (idx === -1) list.push(op.rollup);
    else list[idx] = op.rollup;
    list.sort((a, b) => a.startChapter - b.startChapter || a.endChapter - b.endChapter);
    bible.rollups = list;
    return "rollups";
  }

  if (op.type === "hot_state.set") {
    bible.hotState = { ...op.hotState };
    return "hotState";
  }

  if (op.type === "style.voice_sample") {
    const clean = op.sample.trim();
    if (clean) {
      const next = [clean, ...(bible.style.voiceSamples ?? []).filter((s) => s.trim() !== clean)];
      const voiceSamples = next.slice(0, 4);
      const sources = (bible.style.nativeSamples ?? []).filter((s) =>
        voiceSamples.includes(s.quote),
      );
      const nativeSamples = op.source
        ? [{ ...op.source, quote: clean }, ...sources.filter((s) => s.quote !== clean)]
        : sources;
      bible.style = {
        ...bible.style,
        voiceSamples,
        ...(op.source || bible.style.nativeSamples ? { nativeSamples } : {}),
      };
    }
    return "style";
  }

  const idx = bible.chapters.findIndex((c) => c.chapter === op.record.chapter);
  if (idx === -1) bible.chapters.push(op.record);
  else bible.chapters[idx] = op.record;
  return "chapters";
}
