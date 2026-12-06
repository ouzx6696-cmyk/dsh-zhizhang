import React, { Suspense, lazy, useCallback, useEffect, useRef } from "react";
import { Check, Columns2 } from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Button, Empty, IconButton } from "@zhizhang/ui/primitives";
import type { Target } from "../../../shared/views";
import { askConfirm } from "../../state/confirm";
import { canLeave, toggleCompanionDrawer, trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { ChapterReader } from "../writing/ChapterReader";
import { useFanqie } from "../writing/useFanqie";
import { InlinePatchBanner } from "./InlinePatchBanner";
import { NewChapterDialog } from "./NewChapterDialog";
import { SelectionToolbar } from "./SelectionToolbar";

export { nextChapterId } from "./NewChapterDialog";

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
const CompanionDrawer = lazy(() =>
  import("./CompanionDrawer").then((m) => ({ default: m.CompanionDrawer })),
);
const ActContinuousReader = lazy(() =>
  import("./ActContinuousReader").then((m) => ({ default: m.ActContinuousReader })),
);

function sameChapterSummary(
  prev: readonly { id: string; title: string; status: string; wordCount: number }[],
  next: readonly { id: string; title: string; status: string; wordCount: number }[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.status !== b.status ||
      a.wordCount !== b.wordCount
    ) {
      return false;
    }
  }
  return true;
}

export function FanqieWorkspace({ target, readonly }: { target: Target; readonly: boolean }) {
  const fanqie = useFanqie(target.path);
  const { state, view, dispatch, refresh } = fanqie;
  const mainView = useDesktop((s) => s.view);
  const rowsRev = useDesktop((s) => s.revisions.rows);
  const chapterRev = useDesktop((s) => s.revisions.chapter);
  const workTitle = useDesktop((s) => s.selected?.label ?? "");
  const zenMode = useDesktop((s) => s.zenMode);
  const splitRefOpen = useDesktop((s) => s.splitRefOpen);
  const actRead = useDesktop((s) => s.actRead);
  const jumpChapterId = useDesktop((s) => s.jumpChapterId);
  const creating = useDesktop((s) => s.newChapterOpen);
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
    set({ actRead: null });
  }, [target.path]);

  useEffect(() => {
    if (mainView !== "writing") set({ actRead: null });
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
      set({ actRead: null, jumpChapterId: "", compare: null });
      return;
    }
    if (view.chapters.some((c) => c.id === jumpChapterId)) {
      const targetId = jumpChapterId;
      set({ jumpChapterId: "" });
      void canLeave().then((ok) => {
        if (!aliveRef.current || !ok) return;
        dispatch({ type: "selectChapter", id: targetId });
        set({ actRead: null, compare: null });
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
    if (
      prev.chapter === currentChapterId &&
      prev.title === currentChapterTitle &&
      prev.workTitle === workTitle &&
      prev.source === "chapter" &&
      prev.selection === undefined
    ) {
      return;
    }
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
    const next = view.chapters.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      wordCount: c.wordCount,
    }));
    if (!sameChapterSummary(desktopStore.get().chapters, next)) {
      set({ chapters: next });
    }
  }, [view.chapters]);

  useEffect(
    () => () => {
      trackEditor(null);
      set({ newChapterOpen: false });
    },
    [],
  );

  const chapterIdRef = useRef(state.chapterId);
  chapterIdRef.current = state.chapterId;

  const selectChapter = useCallback(
    (id: string) =>
      run(async () => {
        if (id !== chapterIdRef.current && !(await canLeave())) return;
        dispatch({ type: "selectChapter", id });
        set({ actRead: null, view: "writing", compare: null });
      }),
    [dispatch],
  );

  const current = view.current;
  const compare = useDesktop((s) => s.compare);
  const comparing = compare && compare.target.path === target.path ? compare : null;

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

  const handleFinalize = useCallback(
    (chapterId: string) =>
      run(async () => {
        const ok = await askConfirm(
          `${W.dialogs.finalizeAsk(chapterId)}\n${W.dialogs.finalizeNote}`,
        );
        if (!ok) return;
        await fanqie.finalizeChapter(chapterId).catch(notifyError);
      }),
    [fanqie],
  );

  return (
    <div
      className="zz-workspace zz-workspace--fanqie"
      data-compare={comparing ? "on" : "off"}
      data-zen={zenMode ? "on" : "off"}
    >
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
                buffer={state.buffer}
                readonly={readonly}
                onOpen={selectChapter}
                onReadAct={(req) => {
                  set({ view: "writing", actRead: req });
                }}
                onRefreshChapters={refresh}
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
                onClose={() => set({ actRead: null })}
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
              <ChapterReader
                state={state}
                view={view}
                dispatch={dispatch}
                readonly={readonly}
                onSaveChapter={(body, base, opts) => fanqie.saveChapter(body, base, opts)}
                onEditState={trackEditor}
                editActions={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={splitRefOpen ? C.split.close : C.split.toggle}
                    pressed={splitRefOpen}
                    icon={<Columns2 size={15} />}
                    onClick={() => toggleCompanionDrawer()}
                  />
                }
                actions={
                  current && current.status === "reviewed" ? (
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="chapter-finalize"
                      disabled={readonly || Boolean(state.busyAction)}
                      onClick={() => handleFinalize(current.id)}
                    >
                      <Check size={14} aria-hidden="true" />
                      {COPY["fanqie.action.finalize"]}
                    </Button>
                  ) : null
                }
              />
            </div>
            {splitRefOpen && current ? (
              <Suspense fallback={null}>
                <CompanionDrawer
                  workPath={target.path}
                  chapterId={current.id}
                  chapterPosition={current.position}
                  chapterTitle={state.chapter.title || current.title}
                  chapterBody={state.chapter.body}
                  chapterRevision={state.chapter.revision || current.revision}
                  readonly={readonly}
                  onRestored={async () => {
                    dispatch({ type: "edit", value: false });
                    await refresh();
                  }}
                />
              </Suspense>
            ) : null}
            <SelectionToolbar containerRef={centerRef} />
          </div>
        )}
      </section>
      {creating ? (
        <NewChapterDialog
          work={target.path}
          chapters={view.chapters}
          onClose={() => set({ newChapterOpen: false })}
          onCreated={(id) => {
            set({ newChapterOpen: false });
            pendingSelect.current = id;
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}
