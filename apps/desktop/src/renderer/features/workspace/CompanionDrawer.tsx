import { moveTabFocus } from "../../state/tab-navigation";
import React, { useEffect, useMemo, useState } from "react";
import { AtSign, BookOpen, Check, Copy, History, Search, ShieldAlert, X } from "lucide-react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, IconButton, Skeleton } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { WorkPlanView } from "@zhizhang/fanqie";
import type { Bible } from "@zhizhang/fanqie/bible";
import {
  RHYTHM_INTENT_LABELS,
  findOverdueForeshadowing,
  hotStateAsOf,
} from "@zhizhang/fanqie/studio";
import { addFocusMention, navigate, toggleCompanionDrawer } from "../../state/controller";
import { getCachedBible, getCachedPlan } from "../../state/resourceCache";
import {
  desktopStore,
  isCompactViewport,
  useDesktopShallow,
  type CompanionTab,
} from "../../state/store";
import { run } from "../../format";
import { CompanionHistoryTab } from "./CompanionHistoryTab";
import { CompanionPreflightTab } from "./CompanionPreflightTab";

export function CompanionDrawer({
  embedded = false,
  section,
  pace,
  writing,
  workPath,
  chapterId,
  chapterPosition,
  chapterTitle,
  chapterBody,
  chapterRevision,
  readonly,
  onRestored,
}: {
  embedded?: boolean;
  section?: "context" | "preflight" | "history";
  pace?: import("@zhizhang/fanqie/studio").BookPace;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
  workPath: string;
  chapterId: string;
  chapterPosition: number;
  chapterTitle: string;
  chapterBody: string;
  chapterRevision: string;
  readonly: boolean;
  onRestored: () => Promise<void>;
}) {
  const { storedTab, bibleRev, rowsRev, chapterTrack1, genre } = useDesktopShallow((s) => ({
    storedTab: s.companionTab,
    bibleRev: s.revisions.bible,
    rowsRev: s.revisions.rows,
    chapterTrack1: s.chapterTrack1,
    genre: s.selected?.genre,
  }));
  const tab: CompanionTab =
    embedded && section
      ? section === "preflight"
        ? "preflight"
        : section === "history"
          ? "history"
          : storedTab === "bible"
            ? "bible"
            : "chapter"
      : storedTab;
  const [bible, setBible] = useState<Bible | null>(null);
  const [plan, setPlan] = useState<WorkPlanView | null>(null);
  const [query, setQuery] = useState("");
  const guard = useRequestGuard(workPath);

  useEffect(() => {
    if (embedded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isCompactViewport()) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      toggleCompanionDrawer(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [embedded]);

  useEffect(() => {
    const isCurrent = guard();
    Promise.all([
      getCachedBible(workPath).catch(() => null),
      getCachedPlan(workPath).catch(() => null),
    ])
      .then(([b, p]) => {
        if (!isCurrent()) return;
        setBible(b);
        setPlan(p);
      })
      .catch(() => undefined);
  }, [workPath, bibleRev, rowsRev, guard]);

  const outline = useMemo(
    () => plan?.outlines.find((o) => o.position === chapterPosition),
    [plan, chapterPosition],
  );
  const currentAct = useMemo(() => {
    if (!plan) return undefined;
    for (const v of plan.volumes) {
      const hit = v.acts.find(
        (a) => chapterPosition >= a.startChapter && chapterPosition <= a.endChapter,
      );
      if (hit) return hit;
    }
    return undefined;
  }, [plan, chapterPosition]);
  const hot = useMemo(
    () => (bible ? hotStateAsOf(bible, chapterPosition) : undefined),
    [bible, chapterPosition],
  );
  const overdueThreads = useMemo(
    () => (bible ? findOverdueForeshadowing(bible.threads, chapterPosition) : []),
    [bible, chapterPosition],
  );
  const hasTrack1Alert = Boolean(
    chapterTrack1 && chapterTrack1.chapterId === chapterId && chapterTrack1.count > 0,
  );

  const needle = query.trim().toLowerCase();
  const filteredEntities = useMemo(() => {
    const list = bible?.entities ?? [];
    if (!needle) return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(needle) ||
        e.summary.toLowerCase().includes(needle) ||
        e.aliases.some((a) => a.toLowerCase().includes(needle)),
    );
  }, [bible, needle]);
  const filteredThreads = useMemo(() => {
    const list = (bible?.threads ?? []).filter((t) => t.status === "open");
    if (!needle) return list;
    return list.filter(
      (t) =>
        t.title.toLowerCase().includes(needle) ||
        t.beats.some((b) => b.note.toLowerCase().includes(needle)),
    );
  }, [bible, needle]);

  const citeEntity = (id: string, name: string) => {
    addFocusMention({ kind: "entity", id, label: name });
    notify({ tone: "success", text: C.companion.citedToast(name) });
  };

  const tabs: Array<{ id: CompanionTab; label: string }> = [
    { id: "chapter", label: C.companion.tabChapter },
    { id: "bible", label: C.companion.tabBible },
    { id: "history", label: C.companion.tabHistory },
    { id: "preflight", label: C.companion.tabPreflight },
  ];

  const contextSubTabs: Array<{ id: "chapter" | "bible"; label: string }> = [
    { id: "chapter", label: C.companion.tabChapter },
    { id: "bible", label: C.companion.tabBible },
  ];

  return (
    <aside
      className={
        embedded ? "zz-split-ref zz-companion zz-companion--embedded" : "zz-split-ref zz-companion"
      }
      data-testid="split-reference-fanqie"
      aria-label={C.companion.title}
    >
      {!embedded ? (
        <header className="zz-companion__head">
          <div
            className="zz-companion__tabs"
            role="tablist"
            onKeyDown={moveTabFocus}
            aria-label={C.companion.title}
          >
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`companion-tab-${item.id}`}
                aria-selected={tab === item.id}
                tabIndex={tab === item.id ? 0 : -1}
                aria-controls="zz-companion-panel"
                className="zz-companion__tab"
                onClick={() => desktopStore.set({ companionTab: item.id })}
              >
                {item.label}
                {item.id === "preflight" && hasTrack1Alert ? (
                  <span
                    className="zz-companion__alert-dot"
                    data-testid="companion-preflight-dot"
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            ))}
          </div>
          <IconButton
            size="xs"
            variant="ghost"
            label={C.companion.close}
            icon={<X size={14} />}
            onClick={() => toggleCompanionDrawer(false)}
          />
        </header>
      ) : section === "context" ? (
        <div className="zz-companion__subbar">
          <div
            className="zz-companion__tabs"
            role="tablist"
            onKeyDown={moveTabFocus}
            aria-label={C.dock.tabContext}
          >
            {contextSubTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                data-testid={`companion-tab-${item.id}`}
                aria-selected={tab === item.id}
                tabIndex={tab === item.id ? 0 : -1}
                aria-controls="zz-companion-panel"
                className="zz-companion__tab"
                onClick={() => desktopStore.set({ companionTab: item.id })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div
        className="zz-split-ref__body"
        id="zz-companion-panel"
        role={!embedded || section === "context" ? "tabpanel" : undefined}
        aria-label={
          !embedded || section === "context" ? tabs.find((t) => t.id === tab)?.label : undefined
        }
      >
        {tab === "chapter" ? (
          <>
            <section className="zz-split-ref__section">
              <div className="zz-companion__sec-head">
                <h4>{C.companion.outlineTitle}</h4>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => run(() => navigate({ kind: "board" }))}
                >
                  <BookOpen size={12} aria-hidden="true" />
                  {C.companion.openBoard}
                </Button>
              </div>
              {outline ? (
                <div className="zz-ref-item">
                  <strong>{outline.title}</strong>
                  <span>{outline.synopsis}</span>
                  {outline.hook ? <span>{outline.hook}</span> : null}
                  {outline.rhythmIntent ? (
                    <span className="zz-meta-tag">
                      {C.companion.rhythmLabel} · {RHYTHM_INTENT_LABELS[outline.rhythmIntent]}
                    </span>
                  ) : null}
                </div>
              ) : (
                <p className="zz-muted">{C.companion.noOutline}</p>
              )}
            </section>

            {currentAct ? (
              <section className="zz-split-ref__section">
                <h4>{C.companion.actWallTitle}</h4>
                <div className="zz-ref-item">
                  <strong>{currentAct.title}</strong>
                  {currentAct.hookTrigger ? (
                    <span>
                      {C.companion.actTrigger}: {currentAct.hookTrigger}
                    </span>
                  ) : null}
                  {currentAct.antagonistAgenda ? (
                    <span>
                      {C.companion.actAntagonist}: {currentAct.antagonistAgenda}
                    </span>
                  ) : null}
                  {currentAct.focalMinorCast ? (
                    <span>
                      {C.companion.actMinor}: {currentAct.focalMinorCast}
                    </span>
                  ) : null}
                  {currentAct.stateLockIn || currentAct.stateLockOut ? (
                    <span>
                      {C.companion.actLock}: {currentAct.stateLockIn || "—"} →{" "}
                      {currentAct.stateLockOut || "—"}
                    </span>
                  ) : null}
                </div>
              </section>
            ) : null}

            {overdueThreads.length > 0 ? (
              <section className="zz-split-ref__section" data-testid="companion-overdue-threads">
                <h4>{C.companion.overdueThreadsTitle}</h4>
                <ul className="zz-ref-list">
                  {overdueThreads.map((item) => (
                    <li key={item.threadId} className="zz-ref-item zz-ref-item--warn">
                      <div className="zz-companion__item-head">
                        <strong>{item.title}</strong>
                        <span className="zz-track-pill zz-track-pill--warn zz-tabular">
                          {C.companion.overdueBy(item.overdueBy)}
                        </span>
                      </div>
                      <span>
                        {C.bibleCenter.threadOpenedAt(item.opened)} ·{" "}
                        {C.bibleCenter.threadPlanned(item.plannedPayoff)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {hot ? (
              <section className="zz-split-ref__section">
                <h4>{C.companion.hotStateTitle}</h4>
                <div className="zz-ref-item">
                  {hot.storyClock ? <strong>{hot.storyClock}</strong> : null}
                  {hot.freezeFrame ? <span>{hot.freezeFrame}</span> : null}
                  {hot.presentCast.length > 0 ? (
                    <span>
                      {C.bibleCenter.hotStatePresent}: {hot.presentCast.join("、")}
                    </span>
                  ) : null}
                  {hot.awayCast.length > 0 ? (
                    <span>
                      {C.bibleCenter.hotStateAway}: {hot.awayCast.join("、")}
                    </span>
                  ) : null}
                </div>
              </section>
            ) : null}
          </>
        ) : null}

        {tab === "bible" ? (
          <>
            <div className="zz-companion__search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                className="zz-input"
                data-testid="companion-bible-search"
                value={query}
                placeholder={C.companion.searchPlaceholder}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            {!bible ? (
              <Skeleton lines={5} />
            ) : (
              <>
                <section className="zz-split-ref__section">
                  <h4>{C.split.entitiesTitle}</h4>
                  {filteredEntities.length ? (
                    <ul className="zz-ref-list">
                      {filteredEntities.map((entity) => (
                        <li key={entity.id} className="zz-ref-item">
                          <div className="zz-companion__item-head">
                            <strong>{entity.name}</strong>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => citeEntity(entity.id, entity.name)}
                            >
                              <AtSign size={11} aria-hidden="true" />
                              {C.companion.citeAction}
                            </Button>
                          </div>
                          <span>{entity.summary}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="zz-muted">{C.bibleCenter.emptyEntities}</p>
                  )}
                </section>
                <section className="zz-split-ref__section">
                  <h4>{C.split.threadsTitle}</h4>
                  {filteredThreads.length ? (
                    <ul className="zz-ref-list">
                      {filteredThreads.map((thread) => (
                        <li key={thread.id} className="zz-ref-item">
                          <strong>{thread.title}</strong>
                          <span>
                            {C.bibleCenter.threadOpenedAt(thread.opened)}
                            {thread.plannedPayoff
                              ? ` · ${C.bibleCenter.threadPlanned(thread.plannedPayoff)}`
                              : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="zz-muted">{C.bibleCenter.emptyThreads}</p>
                  )}
                </section>
              </>
            )}
          </>
        ) : null}

        {tab === "history" ? (
          <CompanionHistoryTab
            key={JSON.stringify([workPath, chapterId, chapterRevision])}
            workPath={workPath}
            chapterId={chapterId}
            currentBody={chapterBody}
            currentRevision={chapterRevision}
            readonly={readonly}
            onRestored={onRestored}
          />
        ) : null}

        {tab === "preflight" ? (
          <CompanionPreflightTab
            chapterTitle={chapterTitle}
            body={chapterBody}
            genre={genre}
            pace={pace}
            writing={writing}
            readonly={readonly}
            onJumpLine={(line) => desktopStore.set({ jumpLine: { line, nonce: Date.now() } })}
          />
        ) : null}
      </div>

      <footer className="zz-companion__foot">
        {tab === "bible" ? (
          <Button size="xs" variant="ghost" onClick={() => run(() => navigate({ kind: "bible" }))}>
            <BookOpen size={12} aria-hidden="true" />
            {C.split.openBibleCenter}
          </Button>
        ) : tab === "history" ? (
          <span className="zz-muted">
            <History size={12} aria-hidden="true" /> {chapterId}
          </span>
        ) : tab === "preflight" ? (
          <span className="zz-muted">
            <ShieldAlert size={12} aria-hidden="true" /> {C.companion.tabPreflight}
          </span>
        ) : (
          <span className="zz-muted">
            <Check size={12} aria-hidden="true" /> {COPY["app.name"]}
          </span>
        )}
        <Button size="xs" variant="ghost" onClick={() => run(() => navigate({ kind: "library" }))}>
          <Copy size={12} aria-hidden="true" />
          {C.split.openWarehouse}
        </Button>
      </footer>
    </aside>
  );
}
