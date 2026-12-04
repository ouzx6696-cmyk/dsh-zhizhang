import React, { useCallback, useEffect, useMemo, useState } from "react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Notice, Skeleton } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type {
  AuditFinding,
  Bible,
  BibleOp,
  Entity,
  EntityTimelineResult,
  MemoryRollup,
  Thread,
} from "@zhizhang/fanqie/bible";
import { asOfBible } from "@zhizhang/fanqie/view";
import type { LearningView, Target } from "../../../shared/views";
import { modelReady, openDock, sendMessage, switchView } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { errorText, notifyError, run } from "../../format";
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

const C = DESKTOP_COPY;
type BibleTab = "entities" | "threads" | "knowledge" | "rollups" | "pending" | "learning" | "trace";

export function BibleCenter({ target }: { target: Target }) {
  const work = target.path;
  const revision = useDesktop((s) => s.revisions.bible);
  const chapters = useDesktop((s) => s.chapters);
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const settings = useDesktop((s) => s.settings);

  const [tab, setTab] = useState<BibleTab>("entities");
  const [bible, setBible] = useState<Bible | null>(null);
  const [asOf, setAsOf] = useState(0);
  const [findings, setFindings] = useState<AuditFinding[] | null>(null);
  const [traceResult, setTraceResult] = useState<EntityTimelineResult | null>(null);
  const [learning, setLearning] = useState<LearningView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [editingEntity, setEditingEntity] = useState<{
    open: boolean;
    value: Entity | null;
  } | null>(null);

  const maxChapter = Math.max(chapters.length, bible?.chapters.length ?? 0);
  const bibleGuard = useRequestGuard(work);

  const load = useCallback(async () => {
    const isCurrent = bibleGuard();
    try {
      const [nextBible, nextLearning] = await Promise.all([
        desktop.workbench("fanqie.bible.get", { work }),
        desktop.learning(target).catch(() => null),
      ]);
      if (!isCurrent()) return;
      setBible(nextBible);
      setLearning(nextLearning);
      setError("");
    } catch (err) {
      if (isCurrent()) setError(errorText(err));
    }
  }, [work, target, bibleGuard]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const snapshot = useMemo(
    () => (bible && asOf > 0 ? asOfBible(bible, asOf) : null),
    [bible, asOf],
  );

  const decide = async (id: string, decision: "accept" | "reject") => {
    setBusy(id);
    try {
      await desktop.workbench("fanqie.bible.decide", { work, id, decision });
      await load();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const withBusy = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const acceptAllLocated = () => {
    const targets = bible?.pending.filter((item) => item.located !== false) ?? [];
    if (!targets.length) return;
    return withBusy("accept-all", async () => {
      await desktop.workbench("fanqie.bible.decideMany", {
        work,
        ids: targets.map((item) => item.id),
        decision: "accept",
      });
      await load();
      notify({ tone: "success", text: C.bible.acceptAllDone(targets.length) });
    });
  };

  const runAudit = () =>
    withBusy("audit", async () => {
      const res = await desktop.workbench("fanqie.bible.audit", {
        work,
        upTo: Math.max(1, maxChapter),
      });
      setFindings(res.findings);
    });

  const runTrace = (traceQuery: string, includeBody: boolean) =>
    withBusy("trace", async () => {
      setTraceResult(
        await desktop.workbench("fanqie.bible.trace", { work, query: traceQuery, includeBody }),
      );
    });

  const jumpChapter = (chapterIndex: number, chapterId?: string) => {
    const ch = chapterId ? chapters.find((c) => c.id === chapterId) : chapters[chapterIndex - 1];
    run(() => switchView("writing", ch ? { jumpChapterId: ch.id } : undefined));
  };

  const askAssistantAudit = async () => {
    openDock();
    if (!modelReady(settings)) return;
    try {
      await sendMessage(C.bibleCenter.askAssistantAudit, "book-health");
    } catch (err) {
      notifyError(err);
    }
  };

  const updateLocks = async (entityId: string, locked: string[]) => {
    setBusy(`lock-${entityId}`);
    try {
      await desktop.workbench("fanqie.bible.updateEntityLocks", { work, entityId, locked });
      notify({ tone: "success", text: C.memoryCenter.lockSaved });
      await load();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const upsertRollup = async (rollup: Omit<MemoryRollup, "provenance">) => {
    setBusy("rollup");
    try {
      await desktop.workbench("fanqie.bible.upsertRollup", { work, rollup });
      notify({ tone: "success", text: C.memoryCenter.rollupSaved });
      await load();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const commitAuthorOp = async (busyKey: string, op: BibleOp, successText: string) => {
    setBusy(busyKey);
    try {
      const { items } = await desktop.workbench("fanqie.bible.propose", {
        work,
        ops: [op],
        from: { source: "author", at: new Date().toISOString() },
      });
      if (items[0]) {
        await desktop.workbench("fanqie.bible.decide", {
          work,
          id: items[0].id,
          decision: "accept",
        });
      }
      notify({ tone: "success", text: successText });
      await load();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const saveEntity = async (entity: Entity) => {
    await commitAuthorOp(
      `entity-${entity.id}`,
      { type: "entity.upsert", entity },
      C.bibleCenter.entitySaved,
    );
    setEditingEntity(null);
  };

  const saveThread = async (thread: Thread) => {
    await commitAuthorOp(
      `thread-${thread.id}`,
      { type: "thread.upsert", thread },
      C.bibleCenter.threadSaved,
    );
  };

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

  const askSyncHotState = async () => {
    openDock();
    if (!modelReady(settings)) return;
    try {
      await sendMessage(C.bibleCenter.hotStateSyncPrompt, "extract-ledger");
    } catch (err) {
      notifyError(err);
    }
  };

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
        canSync={!readonly && modelReady(settings)}
        onSync={() => void askSyncHotState()}
        onSettle={() => {
          openDock();
          if (!modelReady(settings)) return;
          void sendMessage(C.bibleCenter.hotStateSettlePrompt, "extract-ledger").catch(notifyError);
        }}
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
          chaptersCount={chapters.length}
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
