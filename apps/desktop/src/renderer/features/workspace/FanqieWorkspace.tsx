import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Columns2, Plus } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Empty, IconButton } from "@zhizhang/ui/primitives";
import { ChapterList, Dialogs, Reader, useFanqie } from "@zhizhang/workbench/client";
import type { Target } from "../../../shared/views";
import { canLeave, trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { RAIL_LIST_SLOT_ID } from "../topbar/LeftRail";
import type { ActReadRequest } from "./ActContinuousReader";
import { ChapterActions } from "./ChapterActions";
import { InlinePatchBanner } from "./InlinePatchBanner";
import { NewChapterDialog } from "./NewChapterDialog";
import { SelectionToolbar } from "./SelectionToolbar";

export { nextChapterId } from "./NewChapterDialog";

const C = DESKTOP_COPY;

const set = desktopStore.set;

const CompareView = lazy(() =>
  import("../canvas/DraftCompare").then((m) => ({ default: m.CompareView })),
);
const OutlineBoard = lazy(() =>
  import("./OutlineBoard").then((m) => ({ default: m.OutlineBoard })),
);
const BibleCenter = lazy(() =>
  import("../bible/BibleCenter").then((m) => ({ default: m.BibleCenter })),
);
const FanqieSplitReference = lazy(() =>
  import("./SplitReferencePane").then((m) => ({ default: m.FanqieSplitReference })),
);
const ActContinuousReader = lazy(() =>
  import("./ActContinuousReader").then((m) => ({ default: m.ActContinuousReader })),
);

export function FanqieWorkspace({ target, readonly }: { target: Target; readonly: boolean }) {
  const fanqie = useFanqie(target.path);
  const { state, view, dispatch, refresh } = fanqie;
  const mainView = useDesktop((s) => s.view);
  const rowsRev = useDesktop((s) => s.revisions.rows);
  const chapterRev = useDesktop((s) => s.revisions.chapter);
  const workTitle = useDesktop((s) => s.selected?.label ?? "");
  const zenMode = useDesktop((s) => s.zenMode);
  const splitRefOpen = useDesktop((s) => s.splitRefOpen);
  const jumpChapterId = useDesktop((s) => s.jumpChapterId);
  const [creating, setCreating] = useState(false);
  const [actRead, setActRead] = useState<ActReadRequest | null>(null);
  const pendingSelect = useRef("");
  const centerRef = useRef<HTMLElement | null>(null);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    setActRead(null);
  }, [target.path]);

  useEffect(() => {
    if (mainView !== "writing") setActRead(null);
  }, [mainView]);

  const firstRevision = useRef(true);
  useEffect(() => {
    if (firstRevision.current) {
      firstRevision.current = false;
      return;
    }
    void refresh();
  }, [rowsRev, chapterRev, refresh]);

  useEffect(() => {
    const id = pendingSelect.current;
    if (id && view.chapters.some((c) => c.id === id)) {
      pendingSelect.current = "";
      dispatch({ type: "selectChapter", id });
    }
  }, [view.chapters, dispatch]);

  useEffect(() => {
    if (!jumpChapterId) return;
    if (jumpChapterId === state.chapterId) {
      setActRead(null);
      set({ jumpChapterId: "", compare: null });
      return;
    }
    if (view.chapters.some((c) => c.id === jumpChapterId)) {
      const targetId = jumpChapterId;
      set({ jumpChapterId: "" });
      void canLeave().then((ok) => {
        if (!aliveRef.current || !ok) return;
        setActRead(null);
        dispatch({ type: "selectChapter", id: targetId });
        set({ compare: null });
      });
      return;
    }
    if (state.phase === "ready" && !state.busyAction) {
      set({ jumpChapterId: "" });
    }
  }, [jumpChapterId, state.chapterId, state.phase, state.busyAction, view.chapters, dispatch]);

  const currentChapterId = view.current?.id;
  const currentChapterTitle = view.current?.title;
  useEffect(() => {
    const prev = desktopStore.get().focus;
    set({
      focus: {
        ...prev,
        chapter: currentChapterId,
        title: currentChapterTitle,
        workTitle,
        source: "chapter",
        selection: undefined,
      },
    });
  }, [currentChapterId, currentChapterTitle, workTitle]);

  useEffect(() => {
    set({
      chapters: view.chapters.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        wordCount: c.wordCount,
      })),
    });
  }, [view.chapters]);

  useEffect(
    () => () => {
      trackEditor(null);
    },
    [],
  );

  const chapterIdRef = useRef(state.chapterId);
  chapterIdRef.current = state.chapterId;
  const activeActPos = view.current?.position ?? view.chapters[0]?.position ?? 1;
  const openCurrentActRead = useCallback(() => {
    void run(async () => {
      if (!(await canLeave())) return;
      const pos = activeActPos;
      const plan = await desktop.workbench("fanqie.plan.get", { work: target.path }).catch(() => ({
        volumes: [],
        outlines: [],
      }));
      for (const vol of plan.volumes) {
        const hit = vol.acts.find((a) => pos >= a.startChapter && pos <= a.endChapter);
        if (hit) {
          setActRead({
            title: hit.title,
            goal: hit.goal,
            actId: hit.id,
            volume: vol.volume,
            startChapter: hit.startChapter,
            endChapter: hit.endChapter,
          });
          set({ view: "writing" });
          return;
        }
      }
      const start = Math.max(1, pos - 2);
      setActRead({
        title: C.outlineBoard.chapterRange(start, start + 5),
        startChapter: start,
        endChapter: start + 5,
      });
      set({ view: "writing" });
    });
  }, [activeActPos, target.path]);

  const selectChapter = useCallback(
    (id: string) =>
      run(async () => {
        if (id !== chapterIdRef.current && !(await canLeave())) return;
        setActRead(null);
        dispatch({ type: "selectChapter", id });
        set({ view: "writing", compare: null });
      }),
    [dispatch],
  );

  const current = view.current;
  const compare = useDesktop((s) => s.compare);
  const stagedChapters = useDesktop((s) => s.stagedChapters);
  const comparing = compare && compare.target.path === target.path ? compare : null;
  const totalWords = view.chapters.reduce((sum, c) => sum + c.wordCount, 0);
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSlotEl(document.getElementById(RAIL_LIST_SLOT_ID));
  }, [zenMode, mainView]);

  // 探测全书磁盘上所有章节的未决候选稿，同步点亮左栏赭橙圆点与顶栏对照切换
  useEffect(() => {
    let alive = true;
    desktop
      .workbench("fanqie.candidate.list", { work: target.path })
      .then(({ candidates }) => {
        if (!alive) return;
        const next: Record<string, string> = {};
        for (const c of candidates) {
          if (!c.rejected && !next[c.chapterId]) next[c.chapterId] = c.id;
        }
        set({ stagedChapters: next });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [target.path, chapterRev, rowsRev]);

  const awaitingIds = useMemo(() => {
    const ids = new Set<string>(Object.keys(stagedChapters));
    if (comparing?.chapter) ids.add(comparing.chapter);
    return ids;
  }, [stagedChapters, comparing?.chapter]);

  const chapterNav = (
    <nav className="zz-rail-chapters" aria-label={C.fanqie.chapters}>
      <header className="zz-nav-head">
        <h2>
          {C.fanqie.chapters}
          <span className="zz-nav-head__count">{view.chapters.length}</span>
        </h2>
        <IconButton
          size="xs"
          variant="ghost"
          label={C.fanqie.newChapter}
          data-testid="new-chapter"
          disabled={readonly}
          icon={<Plus size={14} />}
          onClick={() => setCreating(true)}
        />
      </header>
      <div className="zz-nav-body">
        <ChapterList
          chapters={view.chapters}
          selectedId={state.chapterId}
          awaitingIds={awaitingIds}
          onSelect={selectChapter}
        />
      </div>
      {view.chapters.length ? (
        <footer className="zz-nav-foot">
          {C.fanqie.navTotal(view.chapters.length, totalWords)}
        </footer>
      ) : null}
    </nav>
  );

  return (
    <div
      className="zz-workspace zz-workspace--fanqie"
      data-compare={comparing ? "on" : "off"}
      data-zen={zenMode ? "on" : "off"}
    >
      {slotEl ? createPortal(chapterNav, slotEl) : null}
      <section className="zz-workspace__center" ref={centerRef}>
        {comparing ? (
          <Suspense fallback={null}>
            <CompareView request={comparing} />
          </Suspense>
        ) : mainView === "bible" ? (
          <Suspense fallback={null}>
            <BibleCenter target={target} />
          </Suspense>
        ) : mainView === "board" ? (
          <div className="zz-center-scroll">
            <Suspense fallback={null}>
              <OutlineBoard
                target={target}
                chapters={view.chapters}
                readonly={readonly}
                onOpen={selectChapter}
                onReadAct={(req) => {
                  set({ view: "writing" });
                  setActRead(req);
                }}
                onRefreshChapters={() => void refresh()}
              />
            </Suspense>
          </div>
        ) : actRead ? (
          <>
            <Suspense fallback={null}>
              <ActContinuousReader
                workPath={target.path}
                chapters={view.chapters}
                request={actRead}
                readonly={readonly}
                onClose={() => setActRead(null)}
                onOpenChapter={selectChapter}
              />
            </Suspense>
            <SelectionToolbar containerRef={centerRef} />
          </>
        ) : state.error && !view.chapters.length ? (
          <Empty title={C.fanqie.loadFailed} description={state.error} />
        ) : (
          <div className="zz-writing-split" data-split={splitRefOpen ? "on" : "off"}>
            <div className="zz-writing-split__main">
              {current ? (
                <InlinePatchBanner
                  target={target}
                  docId={current.id}
                  docTitle={state.chapter.title || current.title}
                  docBody={state.chapter.body}
                  docRevision={state.chapter.revision || current.revision}
                  docReady={state.chapter.status === "ready"}
                  editing={state.edit}
                  readonly={readonly}
                  onJumpDoc={(id) => void selectChapter(id)}
                  onSaveDoc={(body, base) => fanqie.saveChapter(body, base)}
                />
              ) : null}
              <Reader
                state={state}
                view={view}
                dispatch={dispatch}
                onSaveChapter={(body, base, opts) => fanqie.saveChapter(body, base, opts)}
                onEditState={trackEditor}
                editActions={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={splitRefOpen ? C.split.close : C.split.toggle}
                    pressed={splitRefOpen}
                    icon={<Columns2 size={15} />}
                    onClick={() => set({ splitRefOpen: !splitRefOpen })}
                  />
                }
                actions={
                  current ? (
                    <ChapterActions
                      chapterId={current.id}
                      status={current.status}
                      readonly={readonly}
                      busy={Boolean(state.busyAction)}
                      splitRefOpen={splitRefOpen}
                      onOpenActRead={view.chapters.length > 0 ? openCurrentActRead : undefined}
                      onToggleSplitRef={() => set({ splitRefOpen: !splitRefOpen })}
                      onFinalize={() =>
                        dispatch({
                          type: "openDialog",
                          dialog: { kind: "finalize", chapterId: current.id },
                        })
                      }
                    />
                  ) : null
                }
              />
            </div>
            {splitRefOpen ? (
              <Suspense fallback={null}>
                <FanqieSplitReference work={target.path} />
              </Suspense>
            ) : null}
            <SelectionToolbar containerRef={centerRef} />
          </div>
        )}
      </section>
      <Dialogs
        state={state}
        dispatch={dispatch}
        onFinalize={(id) => fanqie.finalizeChapter(id).catch(notifyError)}
      />
      {creating ? (
        <NewChapterDialog
          work={target.path}
          chapters={view.chapters}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            pendingSelect.current = id;
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}
