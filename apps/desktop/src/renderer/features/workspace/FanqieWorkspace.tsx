import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Button, Empty } from "@zhizhang/ui/primitives";
import { inspectChapterDualTrack } from "@zhizhang/fanqie/studio";
import type { Target } from "../../../shared/views";
import { askConfirm } from "../../state/confirm";
import { canLeave, trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, sameTarget, useDesktopShallow } from "../../state/store";
import { notifyError, run } from "../../format";
import { isPendingCandidate } from "../canvas/pending-candidate";
import { ChapterReader } from "../writing/ChapterReader";
import { isEditorPending, type EditorGuardSnapshot } from "../writing/guard";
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
const ActContinuousReader = lazy(() =>
  import("./ActContinuousReader").then((m) => ({ default: m.ActContinuousReader })),
);

function sameChapterSummary(
  prev: readonly {
    position: number;
    id: string;
    title: string;
    status: string;
    wordCount: number;
  }[],
  next: readonly {
    position: number;
    id: string;
    title: string;
    status: string;
    wordCount: number;
  }[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.position !== b.position ||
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
  const { route, rowsRev, chapterRev, workTitle, workGenre, zenMode, creating, jumpLine } =
    useDesktopShallow((s) => ({
      route: s.route,
      rowsRev: s.revisions.rows,
      chapterRev: s.revisions.chapter,
      workTitle: s.selected?.label ?? "",
      workGenre: s.selected?.genre,
      zenMode: s.zenMode,
      creating: s.newChapterOpen,
      jumpLine: s.jumpLine,
    }));
  const actRead = route.kind === "act-read" ? route.request : null;
  const jumpChapterId = route.kind === "writing" ? (route.chapterId ?? "") : "";
  const pendingSelect = useRef("");
  const centerRef = useRef<HTMLElement | null>(null);
  const aliveRef = useRef(true);
  const [editorDirty, setEditorDirty] = useState(false);
  const editorDirtyRef = useRef(false);

  const handleEditState = useCallback((snapshot: EditorGuardSnapshot | null) => {
    const nextDirty = isEditorPending(snapshot);
    editorDirtyRef.current = nextDirty;
    setEditorDirty(nextDirty);
    trackEditor(snapshot);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const firstRevision = useRef(true);
  const prevChapterRev = useRef(chapterRev);
  useEffect(() => {
    if (firstRevision.current) {
      firstRevision.current = false;
      prevChapterRev.current = chapterRev;
      return;
    }
    const chapterChanged = chapterRev !== prevChapterRev.current;
    prevChapterRev.current = chapterRev;
    // 同步事件可能晚于本窗口的保存回执。快照返回后再次确认编辑器没有新输入。
    void refresh(
      chapterChanged && !editorDirtyRef.current ? () => !editorDirtyRef.current : undefined,
    );
  }, [rowsRev, chapterRev, refresh]);

  useEffect(() => {
    const id = pendingSelect.current;
    if (id && view.chapters.some((c) => c.id === id)) {
      pendingSelect.current = "";
      if (editorDirtyRef.current) return;
      set({ route: { kind: "writing" } });
      dispatch({ type: "selectChapter", id });
    }
  }, [view.chapters, dispatch]);

  // 路由里的 chapterId 是一次性跳转意图：选中对应章节后收敛为普通正文路由
  useEffect(() => {
    if (!jumpChapterId) return;
    if (jumpChapterId === state.chapterId) {
      set({ route: { kind: "writing" } });
      return;
    }
    if (view.chapters.some((c) => c.id === jumpChapterId)) {
      const targetId = jumpChapterId;
      set({ route: { kind: "writing" } });
      void canLeave().then((ok) => {
        if (!aliveRef.current || !ok) return;
        dispatch({ type: "selectChapter", id: targetId });
      });
      return;
    }
    if (state.phase === "ready" && !state.busyAction) {
      set({ route: { kind: "writing" } });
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
      position: c.position,
      title: c.title,
      status: c.status,
      wordCount: c.wordCount,
    }));
    const { chapters, selected, targets } = desktopStore.get();
    if (!selected || !sameTarget(selected.target, target) || state.work !== target.path) return;
    if (state.phase !== "ready" || state.error) return;
    const counts = {
      chapterCount: next.length,
      finalCount: next.filter((entry) => entry.status === "final").length,
      wordCount: next.reduce((sum, entry) => sum + entry.wordCount, 0),
    };
    // 已取得的目录快照也是书架数字的来源，不再因新建/保存再全盘扫描一遍。
    if (
      selected.chapterCount !== counts.chapterCount ||
      selected.finalCount !== counts.finalCount ||
      selected.wordCount !== counts.wordCount
    ) {
      set({
        chapters: next,
        selected: { ...selected, ...counts },
        targets: targets.map((entry) =>
          sameTarget(entry.target, target) ? { ...entry, ...counts } : entry,
        ),
      });
    } else if (!sameChapterSummary(chapters, next)) set({ chapters: next });
  }, [view.chapters, state.phase, state.error, state.work, target]);

  useEffect(
    () => () => {
      trackEditor(null);
      set({ newChapterOpen: false, chapterTrack1: null, jumpLine: null, activeChapterDoc: null });
    },
    [],
  );

  // 同步当前章快照到全局 store，供统一右栏 StudioInspector 与「本书写法」弹窗共享
  const current = view.current;
  useEffect(() => {
    if (!current || state.chapter.status !== "ready" || state.chapterId !== current.id) {
      set({ activeChapterDoc: null });
      return;
    }
    set({
      activeChapterDoc: {
        workPath: target.path,
        chapterId: current.id,
        position: current.position,
        title: state.chapter.title || current.title,
        body: state.chapter.body,
        revision: state.chapter.revision || current.revision,
        status: current.status,
        wordCount: current.wordCount,
        pace: state.writing?.pace || undefined,
        writing: state.writing,
      },
    });
  }, [
    target.path,
    current,
    state.chapterId,
    state.chapter.status,
    state.chapter.title,
    state.chapter.body,
    state.chapter.revision,
    state.writing,
  ]);

  // 本地 1ms 双轨计算当前章轨 1 红线，供 Agent 跨态提示与伴写出稿红点共用
  useEffect(() => {
    const chId = currentChapterId;
    const chTitle = state.chapter.title || currentChapterTitle || "";
    const body = state.chapter.status === "ready" ? state.chapter.body : "";
    if (!chId || !body.trim()) {
      set({ chapterTrack1: null });
      return;
    }
    const dt = inspectChapterDualTrack(body, {
      title: chTitle,
      genre: workGenre,
      pace: state.writing?.pace || undefined,
      writing: state.writing,
    });
    const count = dt.hardIssues.length + dt.track1.length;
    const codes = [
      ...new Set([...dt.hardIssues.map((d) => d.code), ...dt.track1.map((d) => d.code)]),
    ];
    const lines = [
      ...new Set(
        [...dt.hardIssues.map((d) => d.line), ...dt.track1.map((d) => d.line)].filter(
          (n): n is number => typeof n === "number" && n > 0,
        ),
      ),
    ];
    set({ chapterTrack1: count > 0 ? { chapterId: chId, count, codes, lines } : null });
  }, [
    currentChapterId,
    currentChapterTitle,
    state.chapter.status,
    state.chapter.title,
    state.chapter.body,
    state.writing,
    state.writing?.pace,
    workGenre,
  ]);

  const chapterIdRef = useRef(state.chapterId);
  chapterIdRef.current = state.chapterId;

  const selectChapter = useCallback(
    (id: string) =>
      run(async () => {
        if (id !== chapterIdRef.current && !(await canLeave())) return;
        dispatch({ type: "selectChapter", id });
        set({ route: { kind: "writing" } });
      }),
    [dispatch],
  );

  const comparing =
    route.kind === "compare" && route.request.target.path === target.path ? route.request : null;

  // 探测全书磁盘上所有章节的未决候选稿，同步点亮左栏赭橙圆点与顶栏对照切换
  useEffect(() => {
    let alive = true;
    desktop
      .workbench("fanqie.candidate.list", { work: target.path, pendingOnly: true })
      .then(({ candidates }) => {
        if (!alive) return;
        const next: Record<string, string> = {};
        for (const c of candidates) {
          if (isPendingCandidate(c) && !next[c.chapterId]) next[c.chapterId] = c.id;
        }
        set({ stagedChapters: next });
      })
      .catch((error: unknown) => {
        if (alive) notifyError(error);
      });
    return () => {
      alive = false;
    };
  }, [target.path, chapterRev, rowsRev]);

  const reopen =
    current?.status === "final" ? (
      <Button
        size="sm"
        data-testid="chapter-reopen"
        disabled={readonly || editorDirty || Boolean(state.busyAction)}
        onClick={() =>
          run(async () => {
            if (
              !(await askConfirm({
                message: C.fanqie.reopenConfirm,
                confirmLabel: C.fanqie.reopen,
              }))
            )
              return;
            await desktop.workbench("fanqie.chapter.reopen", {
              work: target.path,
              chapter: current.id,
              base: current.revision,
            });
            await fanqie.refresh();
          })
        }
      >
        {C.fanqie.reopen}
      </Button>
    ) : null;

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
            <CompareView
              key={JSON.stringify([target.path, comparing.chapter, comparing.candidateId])}
              request={comparing}
              pace={state.writing?.pace || undefined}
              writing={state.writing}
            />
          </Suspense>
        ) : route.kind === "bible" ? (
          <Suspense fallback={null}>
            <BibleCenter target={target} />
          </Suspense>
        ) : route.kind === "board" ? (
          <div className="zz-center-scroll">
            <Suspense fallback={null}>
              <OutlineBoard
                target={target}
                chapters={view.chapters}
                writing={state.writing}
                buffer={state.buffer}
                scheduledLocks={state.scheduledLocks}
                readonly={readonly}
                onOpen={selectChapter}
                onReadAct={(req) => {
                  set({ route: { kind: "act-read", request: req } });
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
                writing={state.writing}
                readonly={readonly}
                onClose={() => set({ route: { kind: "writing" } })}
                onOpenChapter={selectChapter}
              />
            </Suspense>
            <SelectionToolbar containerRef={centerRef} />
          </>
        ) : state.error && !view.chapters.length ? (
          <Empty title={C.fanqie.loadFailed} description={state.error} />
        ) : (
          <div className="zz-writing-split" data-split="off">
            <div className="zz-writing-split__main">
              {current ? (
                <InlinePatchBanner
                  target={target}
                  docId={current.id}
                  docTitle={state.chapter.title || current.title}
                  docBody={state.chapter.body}
                  docRevision={state.chapter.revision || current.revision}
                  docReady={state.chapter.status === "ready"}
                  dirty={editorDirty}
                  readonly={readonly || current.status === "final"}
                  onJumpDoc={(id) => void selectChapter(id)}
                  onSaveDoc={(body, base) => fanqie.saveChapter(body, base, { stayEditing: true })}
                />
              ) : null}
              <ChapterReader
                state={state}
                view={view}
                dispatch={dispatch}
                readonly={readonly || current?.status === "final"}
                jumpLine={jumpLine}
                onSaveChapter={fanqie.saveChapter}
                onEditState={handleEditState}
                actions={
                  current && current.status === "reviewed" ? (
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="chapter-finalize"
                      disabled={readonly || editorDirty || Boolean(state.busyAction)}
                      title={editorDirty ? C.fanqie.saveBeforeFinalize : undefined}
                      onClick={() => handleFinalize(current.id)}
                    >
                      <Check size={14} aria-hidden="true" />
                      {COPY["fanqie.action.finalize"]}
                    </Button>
                  ) : (
                    reopen
                  )
                }
                editActions={
                  current && current.status === "reviewed" ? (
                    <Button
                      size="sm"
                      variant="primary"
                      data-testid="chapter-finalize"
                      disabled={readonly || editorDirty || Boolean(state.busyAction)}
                      title={editorDirty ? C.fanqie.saveBeforeFinalize : undefined}
                      onClick={() => handleFinalize(current.id)}
                    >
                      <Check size={14} aria-hidden="true" />
                      {COPY["fanqie.action.finalize"]}
                    </Button>
                  ) : (
                    reopen
                  )
                }
              />
            </div>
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
