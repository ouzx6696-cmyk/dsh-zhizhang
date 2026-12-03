import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog, Empty, IconButton } from "@zhizhang/ui/primitives";
import { ChapterList, Dialogs, Reader, useFanqie } from "@zhizhang/workbench/client";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import type { Target } from "../../../shared/views";
import { canLeave, trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, sameTarget, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { RAIL_LIST_SLOT_ID } from "../topbar/LeftRail";
import { ChapterActions } from "./ChapterActions";
import { InlinePatchBanner } from "./InlinePatchBanner";
import { SelectionToolbar } from "./SelectionToolbar";
import { TextField } from "./TextField";

const C = DESKTOP_COPY;

const set = desktopStore.set;

const CompareView = lazy(() =>
  import("../workflow/DraftCompare").then((m) => ({ default: m.CompareView })),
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

/** 下一个章节编号：ch-001 起按已有最大序号递增。 */
export function nextChapterId(chapters: readonly ChapterRowView[]): string {
  const max = chapters.reduce((top, c) => {
    const match = /^ch-(\d+)$/.exec(c.id);
    return match ? Math.max(top, Number(match[1])) : top;
  }, 0);
  return `ch-${String(Math.max(max, chapters.length) + 1).padStart(3, "0")}`;
}

function NewChapterDialog({
  work,
  chapters,
  onCreated,
  onClose,
}: {
  work: string;
  chapters: readonly ChapterRowView[];
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState(() => nextChapterId(chapters));
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await desktop.workbench("fanqie.chapter.save", {
        work,
        chapter: id.trim(),
        base: "",
        body: "",
        title: title.trim() || undefined,
      });
      onCreated(id.trim());
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={C.fanqie.newChapter}
      closeLabel={COPY.close}
      size="sm"
      testId="new-chapter-dialog"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{COPY.cancel}</Button>
          <Button
            variant="primary"
            data-testid="new-chapter-submit"
            loading={busy}
            disabled={!/^[\w-]+$/.test(id.trim())}
            onClick={() => void submit()}
          >
            {C.fanqie.createChapter}
          </Button>
        </>
      }
    >
      <TextField
        label={C.fanqie.chapterId}
        value={id}
        onChange={setId}
        testId="new-chapter-id"
        hint={C.fanqie.chapterIdHint}
      />
      <TextField
        label={C.fanqie.chapterTitle}
        value={title}
        onChange={setTitle}
        testId="new-chapter-title"
        autoFocus
      />
    </Dialog>
  );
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
  const jumpChapterId = useDesktop((s) => s.jumpChapterId);
  const [creating, setCreating] = useState(false);
  const pendingSelect = useRef("");
  const centerRef = useRef<HTMLElement | null>(null);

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
      set({ jumpChapterId: "" });
      return;
    }
    if (view.chapters.some((c) => c.id === jumpChapterId)) {
      let cancelled = false;
      void canLeave().then((ok) => {
        if (!cancelled && ok) dispatch({ type: "selectChapter", id: jumpChapterId });
      });
      set({ jumpChapterId: "" });
      return () => {
        cancelled = true;
      };
    }
    set({ jumpChapterId: "" });
  }, [jumpChapterId, state.chapterId, view.chapters, dispatch]);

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
  const selectChapter = useCallback(
    (id: string) =>
      run(async () => {
        if (id !== chapterIdRef.current && !(await canLeave())) return;
        dispatch({ type: "selectChapter", id });
        set({ view: "writing" });
      }),
    [dispatch],
  );

  const current = view.current;
  const compare = useDesktop((s) => s.compare);
  const runs = useDesktop((s) => s.runs);
  const compareKind = useDesktop((s) => s.runs.find((r) => r.id === s.compare?.runId)?.kind);
  const comparing = compare && compare.target.path === target.path ? compare : null;
  const totalWords = view.chapters.reduce((sum, c) => sum + c.wordCount, 0);
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSlotEl(document.getElementById(RAIL_LIST_SLOT_ID));
  }, [zenMode, mainView]);

  const awaitingIds = useMemo(() => {
    const ids = new Set<string>();
    let hasUnscopedAwaitingChapter = false;
    for (const r of runs) {
      if (!sameTarget(r.target, target) || r.state !== "awaiting-author") continue;
      if (r.chapterId) ids.add(r.chapterId);
      else if (r.kind === "fanqie.chapter") hasUnscopedAwaitingChapter = true;
    }
    if (hasUnscopedAwaitingChapter && current?.id) ids.add(current.id);
    if (comparing?.chapter) ids.add(comparing.chapter);
    return ids;
  }, [runs, target, current?.id, comparing?.chapter]);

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
            <CompareView request={comparing} kind={compareKind ?? "fanqie.chapter"} />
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
                onRefreshChapters={() => void refresh()}
              />
            </Suspense>
          </div>
        ) : state.error && !view.chapters.length ? (
          <Empty title={C.fanqie.loadFailed} description={state.error} />
        ) : (
          <div className="zz-writing-split" data-split={splitRefOpen ? "on" : "off"}>
            <div className="zz-writing-split__main">
              {current ? (
                <InlinePatchBanner
                  target={target}
                  chapterId={current.id}
                  chapterTitle={state.chapter.title || current.title}
                  chapterBody={state.chapter.body}
                  chapterRevision={state.chapter.revision || current.revision}
                  chapterReady={state.chapter.status === "ready"}
                  editing={state.edit}
                  readonly={readonly}
                  onSelectChapter={(id) => void selectChapter(id)}
                  onSaveChapter={(body, base) => fanqie.saveChapter(body, base)}
                />
              ) : null}
              <Reader
                state={state}
                view={view}
                dispatch={dispatch}
                onSaveChapter={(body, base) => fanqie.saveChapter(body, base)}
                onEditState={trackEditor}
                actions={
                  current ? (
                    <ChapterActions
                      chapterId={current.id}
                      status={current.status}
                      readonly={readonly}
                      busy={Boolean(state.busyAction)}
                      splitRefOpen={splitRefOpen}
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
