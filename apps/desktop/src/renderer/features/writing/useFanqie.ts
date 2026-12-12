import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { desktop } from "../../state/desktop";
import { bodyKey, initialState, reducer } from "./fanqie-state";
import { PREF, writePref } from "./prefs";

export function useFanqie(workPath?: string) {
  const [state, dispatch] = useReducer(reducer, workPath, initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const refreshSeq = useRef(0);

  const activeWork = workPath ?? state.work;

  useEffect(() => {
    if (workPath && workPath !== state.work) {
      dispatch({ type: "selectWork", work: workPath });
    }
  }, [workPath, state.work]);

  useEffect(() => {
    writePref(PREF.work, state.work);
    writePref(PREF.chapter, state.chapterId);
  }, [state.work, state.chapterId]);

  const refresh = useCallback(async () => {
    const current = stateRef.current;
    const work = workPath ?? current.work;
    if (!work) return;
    const selection = current.selection;
    const seq = ++refreshSeq.current;
    dispatch({ type: "loading" });
    try {
      const delta = await desktop.workbench("fanqie.snapshot", {
        work,
        since: current.rowSnapshot.revision || undefined,
      });
      if (seq !== refreshSeq.current) return;
      dispatch({ type: "snapshot", selection, delta, work });
    } catch (error) {
      if (seq !== refreshSeq.current) return;
      dispatch({
        type: "snapshotError",
        selection,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [workPath]);

  useEffect(() => {
    if (workPath && workPath !== state.work) return;
    void refresh();
  }, [refresh, activeWork, state.work, state.selection, workPath]);

  const chapterBodyKey = bodyKey(state);
  useEffect(() => {
    if (!chapterBodyKey || !activeWork || !state.chapterId) return undefined;
    let alive = true;
    dispatch({
      type: "body",
      value: { key: chapterBodyKey, status: "loading", error: null },
    });
    desktop
      .workbench("fanqie.chapter.get", { work: activeWork, chapter: state.chapterId })
      .then((res) => {
        if (!alive) return;
        dispatch({
          type: "body",
          value: {
            key: chapterBodyKey,
            status: "ready",
            body: res.body,
            title: res.title,
            revision: res.revision,
            chapterStatus: res.status,
            error: null,
          },
        });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        dispatch({
          type: "body",
          value: {
            key: chapterBodyKey,
            status: "error",
            error: error instanceof Error ? error.message : String(error),
          },
        });
      });
    return () => {
      alive = false;
    };
  }, [chapterBodyKey, activeWork, state.chapterId]);

  const saveChapter = useCallback(
    async (
      body: string,
      base: string,
      opts?: { title?: string; stayEditing?: boolean; allowEmpty?: boolean },
    ) => {
      const current = stateRef.current;
      const work = workPath ?? current.work;
      if (!work || !current.chapterId) return;
      dispatch({ type: "busy", action: "save" });
      try {
        const saved = await desktop.workbench("fanqie.chapter.save", {
          work,
          chapter: current.chapterId,
          base,
          body,
          ...(opts?.title ? { title: opts.title } : {}),
          ...(opts?.allowEmpty ? { allowEmpty: true } : {}),
        });
        dispatch({
          type: "chapterSaved",
          body,
          revision: saved.revision,
          row: saved.row,
          stayEditing: opts?.stayEditing,
        });
        return saved.revision;
      } finally {
        dispatch({ type: "busy", action: "" });
      }
    },
    [workPath],
  );

  const finalizeChapter = useCallback(
    async (chapterId: string) => {
      const current = stateRef.current;
      const work = workPath ?? current.work;
      if (!work) return;
      const base =
        (current.chapterId === chapterId && current.chapter.status === "ready"
          ? current.chapter.revision
          : "") ||
        current.rowSnapshot.byId[chapterId]?.revision ||
        "";
      dispatch({ type: "busy", action: "finalize" });
      try {
        await desktop.workbench("fanqie.chapter.finalize", { work, chapter: chapterId, base });
        await refresh();
      } finally {
        dispatch({ type: "busy", action: "" });
      }
    },
    [workPath, refresh],
  );

  const chapters = useMemo(
    () => [...state.rowSnapshot.rows].sort((a, b) => a.position - b.position),
    [state.rowSnapshot],
  );
  const view = useMemo(
    () => ({
      chapters,
      current: chapters.find((c) => c.id === state.chapterId) ?? null,
      revision: state.rowSnapshot.revision,
    }),
    [chapters, state.chapterId, state.rowSnapshot.revision],
  );

  return {
    state,
    view,
    dispatch,
    refresh,
    saveChapter,
    finalizeChapter,
  };
}
