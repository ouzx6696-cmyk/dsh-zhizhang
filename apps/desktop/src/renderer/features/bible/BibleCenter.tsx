import React, { useMemo } from "react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Notice, Skeleton } from "@zhizhang/ui/primitives";
import { asOfBible } from "@zhizhang/fanqie/view";
import type { Target } from "../../../shared/views";
import {
  BibleKnowledgeTab,
  BibleLearningTab,
  BiblePendingTab,
  BibleTraceTab,
} from "./BibleCenterTabs";
import { BibleEntitiesTab } from "./BibleEntitiesTab";
import { BibleEntityDialog } from "./BibleEntityDialog";
import { BibleHotStateCard } from "./BibleHotStateCard";
import { BibleRollupsTab } from "./BibleRollupsTab";
import { BibleThreadsTab } from "./BibleThreadsTab";
import { useBibleCenter, type BibleTab } from "./useBibleCenter";

const C = DESKTOP_COPY;

export function BibleCenter({ target }: { target: Target }) {
  const {
    tab,
    setTab,
    bible,
    asOf,
    setAsOf,
    findings,
    traceResult,
    learning,
    error,
    busy,
    editingEntity,
    setEditingEntity,
    readonly,
    chaptersCount,
    canSync,
    maxChapter,
    decide,
    acceptAllLocated,
    runAudit,
    runTrace,
    jumpChapter,
    askAssistantAudit,
    askSyncHotState,
    askSettleHotState,
    updateLocks,
    upsertRollup,
    saveEntity,
    saveThread,
  } = useBibleCenter(target);

  const snapshot = useMemo(
    () => (bible && asOf > 0 ? asOfBible(bible, asOf) : null),
    [bible, asOf],
  );

  const activeEntities = useMemo(
    () => (snapshot ? snapshot.entities : (bible?.entities ?? [])),
    [snapshot, bible],
  );
  const activeStates = snapshot ? snapshot.states : (bible?.states ?? []);
  const activeThreads = snapshot ? snapshot.threads : (bible?.threads ?? []);
  const activeKnowledge = snapshot ? snapshot.knowledge : (bible?.knowledge ?? []);
  const activeRollups = snapshot ? (snapshot.rollups ?? []) : (bible?.rollups ?? []);
  const viewReadonly = readonly || asOf > 0;

  if (error) {
    return (
      <section className="zz-center-page" data-testid="bible-center">
        <Notice tone="bad" message={error} />
      </section>
    );
  }
  if (!bible) {
    return (
      <section className="zz-center-page" data-testid="bible-center">
        <Skeleton lines={10} />
      </section>
    );
  }

  const openThreadsCount = bible.threads.filter((t) => t.status === "open").length;
  const tabs: { id: BibleTab; label: string; count?: number }[] = [
    { id: "entities", label: C.bibleCenter.tabEntities, count: activeEntities.length },
    { id: "threads", label: C.bibleCenter.tabThreads, count: openThreadsCount },
    { id: "knowledge", label: C.bibleCenter.tabKnowledge, count: activeKnowledge.length },
    { id: "rollups", label: C.memoryCenter.tabRollups, count: activeRollups.length },
    { id: "pending", label: C.bibleCenter.tabPending, count: bible.pending.length },
    { id: "learning", label: C.bibleCenter.tabLearning, count: learning?.rules.length ?? 0 },
    { id: "trace", label: C.bibleCenter.tabTrace, count: traceResult?.events.length },
  ];

  return (
    <section
      className="zz-center-page zz-bible-center"
      data-testid="bible-center"
      aria-label={C.bibleCenter.title}
    >
      <header className="zz-page-head">
        <div>
          <h1>{C.bibleCenter.title}</h1>
          <p className="zz-muted">
            {C.bible.stats(bible.entities.length, openThreadsCount, bible.knowledge.length)}
          </p>
        </div>
        {maxChapter > 0 &&
        (tab === "entities" || tab === "threads" || tab === "knowledge" || tab === "rollups") ? (
          <label className="zz-timeline-scrub">
            <span>{asOf > 0 ? C.bibleCenter.asOfLabel(asOf) : C.bibleCenter.allChapters}</span>
            <input
              type="range"
              min={0}
              max={maxChapter}
              value={asOf}
              onChange={(e) => setAsOf(Number(e.target.value))}
            />
          </label>
        ) : null}
      </header>

      <BibleHotStateCard
        hotState={bible.hotState}
        voiceSamplesCount={bible.style.voiceSamples.length}
        latestChapterPos={maxChapter}
        canSync={canSync}
        onSync={() => void askSyncHotState()}
        onSettle={askSettleHotState}
      />

      <nav className="zz-page-tabs" role="tablist">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            data-testid={`bible-tab-${item.id}`}
            className="zz-page-tab"
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.count !== undefined ? <span className="zz-tabular">{item.count}</span> : null}
          </button>
        ))}
      </nav>

      {tab === "entities" ? (
        <BibleEntitiesTab
          entities={activeEntities}
          states={activeStates}
          readonly={viewReadonly}
          busy={busy}
          onUpdateLocks={updateLocks}
          onCreateEntity={() => setEditingEntity({ open: true, value: null })}
          onEditEntity={(entity) => setEditingEntity({ open: true, value: entity })}
        />
      ) : null}

      {tab === "rollups" ? (
        <BibleRollupsTab
          rollups={activeRollups}
          readonly={viewReadonly}
          busy={busy === "rollup"}
          onUpsert={upsertRollup}
        />
      ) : null}

      {tab === "threads" ? (
        <BibleThreadsTab
          threads={activeThreads}
          chaptersCount={chaptersCount}
          maxChapter={maxChapter}
          readonly={viewReadonly}
          busy={busy}
          onSaveThread={saveThread}
          onJumpChapter={(pos) => jumpChapter(pos)}
        />
      ) : null}

      {tab === "knowledge" ? <BibleKnowledgeTab items={activeKnowledge} /> : null}

      {tab === "pending" ? (
        <BiblePendingTab
          pending={bible.pending}
          findings={findings}
          maxChapter={maxChapter}
          readonly={readonly}
          busy={busy}
          onRunAudit={() => void runAudit()}
          onAskAssistantAudit={() => void askAssistantAudit()}
          onDecide={(id, decision) => void decide(id, decision)}
          onAcceptAllLocated={() => void acceptAllLocated()}
        />
      ) : null}

      {tab === "learning" ? <BibleLearningTab learning={learning} /> : null}

      {tab === "trace" ? (
        <BibleTraceTab
          result={traceResult}
          busy={busy === "trace"}
          onTrace={(q, body) => void runTrace(q, body)}
          onJumpChapter={(pos, cid) => jumpChapter(pos, cid)}
        />
      ) : null}

      {editingEntity?.open ? (
        <BibleEntityDialog
          initial={editingEntity.value}
          busy={busy.startsWith("entity-")}
          onClose={() => setEditingEntity(null)}
          onSave={saveEntity}
        />
      ) : null}
    </section>
  );
}
