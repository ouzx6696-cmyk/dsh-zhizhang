import type { ChapterRowView, FanqieSnapshotDelta } from "@zhizhang/fanqie/view";
import { PREF, readPref } from "../shared/prefs.js";
import {
  applySnapshotDelta,
  createRowSnapshotState,
  type RowSnapshotState,
} from "../shared/snapshotState.js";

export interface BodySlotState {
  status: "idle" | "loading" | "ready" | "error";
  key: string;
  body: string;
  title: string;
  revision: string;
  chapterStatus: string;
  error: string | null;
}

export interface FanqieDialogState {
  kind: "finalize";
  chapterId: string;
}

export interface FanqieState {
  phase: "boot" | "ready" | "error";
  selection: number;
  work: string;
  rowSnapshot: RowSnapshotState<ChapterRowView>;
  loading: boolean;
  error: string | null;
  lastRefresh: string | null;
  chapterId: string;
  chapter: BodySlotState;
  bodyEpoch: number;
  edit: boolean;
  dialog: FanqieDialogState | null;
  busyAction: string;
}

export const idleBody: BodySlotState = {
  status: "idle",
  key: "",
  body: "",
  title: "",
  revision: "",
  chapterStatus: "",
  error: null,
};

export type FanqieAction =
  | { type: "loading" }
  | { type: "snapshot"; selection: number; delta: FanqieSnapshotDelta; work: string }
  | { type: "snapshotError"; selection: number; error: string }
  | { type: "selectWork"; work: string }
  | { type: "selectChapter"; id: string }
  | { type: "edit"; value: boolean }
  | { type: "body"; value: Partial<BodySlotState> & { key: string } }
  | { type: "chapterSaved"; body: string; revision: string; row: ChapterRowView }
  | { type: "reloadBodies" }
  | { type: "openDialog"; dialog: FanqieDialogState }
  | { type: "closeDialog" }
  | { type: "busy"; action: string };

export function initialState(initialWork?: string): FanqieState {
  return {
    phase: "boot",
    selection: 0,
    work: initialWork || readPref(PREF.work, ""),
    rowSnapshot: createRowSnapshotState<ChapterRowView>(),
    loading: false,
    error: null,
    lastRefresh: null,
    chapterId: readPref(PREF.chapter, ""),
    chapter: idleBody,
    bodyEpoch: 0,
    edit: false,
    dialog: null,
    busyAction: "",
  };
}

export function reducer(state: FanqieState, action: FanqieAction): FanqieState {
  switch (action.type) {
    case "loading":
      return { ...state, loading: true };
    case "snapshot": {
      if (action.selection !== state.selection) return state;
      const rowSnapshot = applySnapshotDelta(state.rowSnapshot, action.delta);
      const chapters = [...rowSnapshot.rows].sort((a, b) => a.position - b.position);
      let chapterId = state.chapterId;
      if (chapterId && !chapters.some((c) => c.id === chapterId)) chapterId = "";
      if (!chapterId && chapters.length) chapterId = chapters[0].id;
      const next: FanqieState = {
        ...state,
        phase: "ready",
        loading: false,
        error: null,
        lastRefresh: new Date().toISOString(),
        work: action.work || state.work,
        rowSnapshot,
        chapterId,
        bodyEpoch: state.chapter.status === "error" ? state.bodyEpoch + 1 : state.bodyEpoch,
      };
      if (next.chapter.key !== bodyKey(next)) {
        next.chapter = idleBody;
      }
      if (chapterId !== state.chapterId) {
        next.dialog = null;
      }
      return next;
    }
    case "snapshotError":
      if (action.selection !== state.selection) return state;
      return {
        ...state,
        phase: state.rowSnapshot.rows.length ? "ready" : "error",
        loading: false,
        error: action.error,
      };
    case "selectWork":
      if (action.work === state.work) return state;
      return {
        ...state,
        work: action.work,
        selection: state.selection + 1,
        rowSnapshot: createRowSnapshotState<ChapterRowView>(),
        chapterId: "",
        chapter: idleBody,
        dialog: null,
        edit: false,
        phase: "boot",
      };
    case "selectChapter":
      if (action.id === state.chapterId) return state;
      return {
        ...state,
        chapterId: action.id,
        dialog: null,
        chapter: idleBody,
        edit: false,
      };
    case "edit":
      return { ...state, edit: action.value };
    case "body":
      if (action.value.key !== bodyKey(state)) return state;
      return { ...state, chapter: { ...idleBody, ...action.value } };
    case "chapterSaved": {
      const hasRow = Boolean(state.rowSnapshot.byId[action.row.id]);
      const nextRows = hasRow
        ? state.rowSnapshot.rows.map((item) => (item.id === action.row.id ? action.row : item))
        : [...state.rowSnapshot.rows, action.row];
      const nextSnapshot: RowSnapshotState<ChapterRowView> = {
        ...state.rowSnapshot,
        rows: nextRows,
        byId: { ...state.rowSnapshot.byId, [action.row.id]: action.row },
      };
      const baseNext: FanqieState = {
        ...state,
        edit: false,
        lastRefresh: new Date().toISOString(),
        rowSnapshot: nextSnapshot,
      };
      const nextKey = bodyKey(baseNext);
      return {
        ...baseNext,
        chapter: {
          status: "ready",
          key: nextKey,
          body: action.body,
          title: action.row.title,
          revision: action.revision,
          chapterStatus: action.row.status,
          error: null,
        },
      };
    }
    case "reloadBodies":
      // 编辑中不重读（D3）：保存 / 取消会先退出编辑再触发重读。
      if (state.edit && state.chapter.status === "ready") return state;
      return { ...state, bodyEpoch: state.bodyEpoch + 1, chapter: idleBody };
    case "openDialog":
      return { ...state, dialog: action.dialog };
    case "closeDialog":
      return { ...state, dialog: null };
    case "busy":
      return { ...state, busyAction: action.action };
    default:
      return state;
  }
}

export interface FanqieDerived {
  chapters: ChapterRowView[];
  current: ChapterRowView | null;
  revision: string;
}

export function derive(state: FanqieState): FanqieDerived {
  const chapters = [...state.rowSnapshot.rows].sort((a, b) => a.position - b.position);
  const current = chapters.find((c) => c.id === state.chapterId) ?? null;
  return {
    chapters,
    current,
    revision: state.rowSnapshot.revision,
  };
}

export function bodyKey(state: FanqieState): string {
  if (!state.work || !state.chapterId) return "";
  // 编辑中正文键冻结：后台刷新带来的当前章 revision 变化不重读正文、不把作者踢出编辑器；
  // 退出编辑后键随最新 revision 重算，再按需重读（D3）。保存时的基线冲突由编辑器自己的 base 校验兜住。
  if (state.edit && state.chapter.status === "ready" && state.chapter.key) return state.chapter.key;
  const current = state.rowSnapshot.byId[state.chapterId];
  return JSON.stringify([state.work, state.chapterId, current?.revision ?? "", state.bodyEpoch]);
}
