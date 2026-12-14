import { moveTabFocus } from "../../state/tab-navigation";
import React, { useMemo } from "react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Notice, Segmented, Skeleton } from "@zhizhang/ui/primitives";
import { asOfBible } from "@zhizhang/fanqie/view";
import type { Target } from "../../../shared/views";
import { BibleKnowledgeTab, BiblePendingTab, BibleTraceTab } from "./BibleCenterTabs";
import { BibleEntitiesTab } from "./BibleEntitiesTab";
import { BibleEntityDialog } from "./BibleEntityDialog";
import { BibleHotStateCard } from "./BibleHotStateCard";
import { BibleRollupsTab } from "./BibleRollupsTab";
import { BibleThreadsTab } from "./BibleThreadsTab";
import { BibleVoiceCard } from "./BibleVoiceCard";
import {
  useBibleCenter,
  type BibleTab,
  type EntitiesSubView,
  type MemorySubView,
} from "./useBibleCenter";

const C = DESKTOP_COPY;

export function BibleCenter({ target }: { target: Target }) {
  const {
    tab,
    setTab,
    entitiesSub,
    setEntitiesSub,
    memorySub,
    setMemorySub,
    bible,
    asOf,
    setAsOf,
    findings,
    traceResult,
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
    {
      id: "memory",
      label: C.bibleCenter.tabMemory,
      count: activeRollups.length + activeKnowledge.length,
    },
    { id: "pending", label: C.bibleCenter.tabPending, count: bible.pending.length },
  ];
  const showScrubber =
    maxChapter > 0 &&
    ((tab === "entities" && entitiesSub === "cards") || tab === "threads" || tab === "memory");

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
        {showScrubber ? (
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

      <BibleVoiceCard workPath={target.path} voiceSamples={bible.style.voiceSamples} />

      <nav
        className="zz-page-tabs"
        role="tablist"
        aria-label={C.bibleCenter.title}
        onKeyDown={moveTabFocus}
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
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
        <div className="zz-stack">
          <div className="zz-row">
            <Segmented<EntitiesSubView>
              size="sm"
              label={C.bibleCenter.tabEntities}
              testId="bible-entities-sub"
              value={entitiesSub}
              options={[
                { value: "cards", label: C.bibleCenter.subEntitiesCards },
                { value: "trace", label: C.bibleCenter.subEntitiesTrace },
              ]}
              onChange={setEntitiesSub}
            />
          </div>
          {entitiesSub === "cards" ? (
            <BibleEntitiesTab
              entities={activeEntities}
              states={activeStates}
              readonly={viewReadonly}
              busy={busy}
              onUpdateLocks={updateLocks}
              onCreateEntity={() => setEditingEntity({ open: true, value: null })}
              onEditEntity={(entity) => setEditingEntity({ open: true, value: entity })}
            />
          ) : (
            <BibleTraceTab
              result={traceResult}
              busy={busy === "trace"}
              onTrace={(q, body) => void runTrace(q, body)}
              onJumpChapter={(pos, cid) => jumpChapter(pos, cid)}
            />
          )}
        </div>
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

      {tab === "memory" ? (
        <div className="zz-stack">
          <div className="zz-row">
            <Segmented<MemorySubView>
              size="sm"
              label={C.bibleCenter.tabMemory}
              testId="bible-memory-sub"
              value={memorySub}
              options={[
                { value: "rollups", label: C.bibleCenter.subMemoryRollups },
                { value: "knowledge", label: C.bibleCenter.subMemoryKnowledge },
              ]}
              onChange={setMemorySub}
            />
          </div>
          {memorySub === "rollups" ? (
            <BibleRollupsTab
              rollups={activeRollups}
              readonly={viewReadonly}
              busy={busy === "rollup"}
              onUpsert={upsertRollup}
            />
          ) : (
            <BibleKnowledgeTab items={activeKnowledge} />
          )}
        </div>
      ) : null}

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
