import type { Bible, Evidence, FactScope, Provenance } from "../bible/types.js";
import { asOfBible } from "../bible/view.js";
import type { ResolvedChapterPlan } from "../domain/plan.js";
import type { ChapterRowView } from "../view/snapshot.js";

export function historicalRows(rows: readonly ChapterRowView[], boundary: number) {
  const byPosition = new Map<number, ChapterRowView | null>();
  for (const row of rows) {
    if (row.position < 1 || row.position > boundary) continue;
    byPosition.set(row.position, byPosition.has(row.position) ? null : row);
  }
  return [...byPosition.values()]
    .filter((row): row is ChapterRowView => row !== null)
    .sort((a, b) => a.position - b.position);
}

/** Filter before deduplication, ranking, diagnostics and retrieval, so a later row cannot win. */
export function selectHistory(
  stored: Bible,
  rows: readonly ChapterRowView[],
  boundary: number,
  target = boundary + 1,
) {
  const versions = new Map(rows.map((row) => [row.position, row]));
  const excluded = new Map<string, number>();
  function reject(reason: string) {
    excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
    return false;
  }
  const known = (chapter?: number) => Boolean(chapter && chapter > 0 && chapter <= boundary);
  function dated(p: Provenance) {
    if (p.chapter !== undefined) return known(p.chapter) || reject("超出事实边界");
    // Ledger entries (including AI-extracted entities/states and imported
    // summaries) legitimately arrive without a source chapter.  Only reject a
    // ledger provenance when it actually names a chapter outside the boundary.
    // Source-revision and validity checks below still apply when recorded.
    return true;
  }
  function current(row: FactScope, chapter: number, evidence?: Evidence) {
    if (
      !known(chapter) ||
      (row.validFrom && row.validFrom > boundary) ||
      (row.validUntil && row.validUntil < boundary)
    )
      return reject("超出有效时间");
    if (row.confirmation && row.confirmation !== "confirmed") return reject("未确认或已失效");
    if (
      evidence &&
      (!known(evidence.chapter) ||
        !evidence.located ||
        (evidence.revision && evidence.revision !== versions.get(evidence.chapter)?.revision))
    )
      return reject("证据未核验或过期");
    return (
      !row.sourceRevision ||
      row.sourceRevision === versions.get(chapter)?.revision ||
      reject("来源版本已变化")
    );
  }
  const chapters = stored.chapters.filter((c) => {
    const row = versions.get(c.position);
    return (
      (row?.id === c.chapter && row.revision === c.revision && current(c, c.position)) ||
      reject("摘要越界或版本不符")
    );
  });
  const hot = stored.hotState;
  const bible: Bible = {
    ...stored,
    chapters,
    pending: [],
    hotState: hot && current(hot, hot.asOfChapter) ? hot : undefined,
    entities: stored.entities
      .filter(
        (e) =>
          dated(e.provenance) &&
          (e.provenance.chapter
            ? current(e, e.provenance.chapter)
            : !e.sourceRevision || reject("动态信息缺少来源章")),
      )
      .map((e) => {
        const { hiddenCard, revealAt, ...visible } = e;
        return hiddenCard && revealAt && revealAt <= target
          ? { ...visible, summary: `${visible.summary}（本章可揭示：${hiddenCard}）` }
          : visible;
      }),
    states: stored.states.filter(
      (s) =>
        s.status === "confirmed" &&
        dated(s.provenance) &&
        current(s, s.provenance.chapter ?? s.evidence?.chapter ?? s.since, s.evidence),
    ),
    knowledge: stored.knowledge.filter(
      (k) => k.readerSeen !== false && current(k, k.since, k.evidence),
    ),
    threads: stored.threads
      .filter((t) => current(t, t.opened))
      .map((t) => ({
        ...t,
        beats: t.beats.filter((beat) => current({}, beat.chapter, beat.evidence)),
        plannedPayoff: t.plannedPayoff && t.plannedPayoff <= target ? t.plannedPayoff : undefined,
      })),
    rollups: (stored.rollups ?? []).filter((r) => dated(r.provenance) && current(r, r.endChapter)),
  };
  const view = asOfBible(bible, boundary);
  // asOfBible treats rollup position as the next chapter being written.
  view.rollups = [...(bible.rollups ?? [])]
    .sort((a, b) => b.endChapter - a.endChapter)
    .filter(
      (row, i, all) =>
        all.slice(0, i).filter((r) => r.scope === row.scope).length < (row.scope === "act" ? 2 : 1),
    );
  return {
    bible,
    view,
    exclusions: [...excluded].map(([why, count]) => `${why}，已排除 ${count} 条`),
  };
}

/** Free-form reveal limits are interpreted conservatively. Never infer permission from a negation. */
export function writingPlan(plan: ResolvedChapterPlan): ResolvedChapterPlan {
  const { act, volume, outlineItem, position } = plan;
  const limits = [volume?.revealLimit, act?.revealLimit, outlineItem?.revealLimit].filter(
    (v): v is string => Boolean(v?.trim()),
  );
  const allowed = (text?: string) =>
    text &&
    act &&
    position >= act.endChapter - 1 &&
    position <= act.endChapter &&
    limits.length &&
    limits.every((v) => ["允许幕末预期", text, `允许揭示${text}`].includes(v.trim()))
      ? text
      : undefined;
  const safeAct = act && {
    ...act,
    escalation: undefined,
    antagonistAgenda: undefined,
    focalMinorCast: undefined,
    climax: allowed(act.climax),
    stateLockOut: allowed(act.stateLockOut),
    closing: allowed(act.closing),
  };
  return {
    ...plan,
    nextChapter: undefined,
    volume: volume && {
      ...volume,
      summary: "",
      exitGoal: undefined,
      closing: undefined,
      acts: safeAct ? [safeAct] : [],
    },
    act: safeAct,
  };
}
