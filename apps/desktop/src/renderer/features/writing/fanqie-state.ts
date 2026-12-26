import type {
  ChapterRowView,
  FanqieSnapshotDelta,
  SerialBufferMetrics,
} from "@zhizhang/fanqie/view";
import { PREF, readPref } from "./prefs";
import { applySnapshotDelta, createRowSnapshotState, type RowSnapshotState } from "./snapshot";

export interface BodySlotState {
  status: "idle" | "loading" | "ready" | "error";
  key: string;
  body: string;
  title: string;
  revision: string;
  chapterStatus: string;
  error: string | null;
}

export interface FanqieState {
  phase: "boot" | "ready" | "error";
  selection: number;
  work: string;
  rowSnapshot: RowSnapshotState<ChapterRowView>;
  writing?: FanqieSnapshotDelta["writing"];
  buffer?: SerialBufferMetrics;
  scheduledLocks?: string[];
  loading: boolean;
  error: string | null;
  lastRefresh: string | null;
  chapterId: string;
  chapter: BodySlotState;
  bodyEpoch: number;
  edit: boolean;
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
  | {
      type: "snapshot";
      selection: number;
      delta: FanqieSnapshotDelta;
      work: string;
      recheck?: Pick<BodySlotState, "key" | "revision">;
    }
  | { type: "snapshotError"; selection: number; error: string }
  | { type: "selectWork"; work: string }
  | { type: "selectChapter"; id: string }
  | { type: "edit"; value: boolean }
  | { type: "body"; value: Partial<BodySlotState> & { key: string } }
  | {
      type: "chapterSaved";
      body: string;
      revision: string;
      row: ChapterRowView;
      stayEditing?: boolean;
    }
  | { type: "reloadBodies"; force?: boolean }
  | { type: "busy"; action: string };

export function initialState(initialWork?: string): FanqieState {
  const savedWork = readPref(PREF.work, "");
  const work = initialWork || savedWork;
  const chapterId = !initialWork || initialWork === savedWork ? readPref(PREF.chapter, "") : "";
  return {
    phase: "boot",
    selection: 0,
    work,
    rowSnapshot: createRowSnapshotState<ChapterRowView>(),
    loading: false,
    error: null,
    lastRefresh: null,
    chapterId,
    chapter: idleBody,
    bodyEpoch: 0,
    edit: true,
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
        ...(action.delta.full ? { writing: action.delta.writing } : {}),
        ...(action.delta.buffer !== undefined ? { buffer: action.delta.buffer } : {}),
        ...(action.delta.scheduledLocks !== undefined
          ? { scheduledLocks: action.delta.scheduledLocks }
          : {}),
        chapterId,
        bodyEpoch: state.chapter.status === "error" ? state.bodyEpoch + 1 : state.bodyEpoch,
      };
      // 同版本保留编辑器和本窗口暂存槽。真正的外部改稿才触发重读。
      if (
        action.recheck?.key === state.chapter.key &&
        action.recheck.revision === state.chapter.revision &&
        state.chapter.status === "ready" &&
        state.chapterId === chapterId &&
        rowSnapshot.byId[chapterId]?.revision !== state.chapter.revision
      ) {
        next.bodyEpoch++;
        next.chapter = idleBody;
      }
      if (next.chapter.key !== bodyKey(next)) {
        next.chapter = idleBody;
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
        writing: undefined,
        buffer: undefined,
        scheduledLocks: undefined,
        chapterId: "",
        chapter: idleBody,
        edit: true,
        phase: "boot",
      };
    case "selectChapter":
      if (action.id === state.chapterId) return state;
      return {
        ...state,
        chapterId: action.id,
        chapter: idleBody,
        edit: true,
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
        edit: action.stayEditing ? state.edit : false,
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
      // 编辑中默认不重读，除非外部更新强制刷新干净态正文。
      if (!action.force && state.edit && state.chapter.status === "ready") return state;
      return { ...state, bodyEpoch: state.bodyEpoch + 1, chapter: idleBody };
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

export function bodyKey(state: FanqieState): string {
  if (!state.work || !state.chapterId) return "";
  // 编辑中正文键冻结：后台刷新带来的当前章 revision 变化不重读正文、不把作者踢出编辑器。
  if (state.edit && state.chapter.status === "ready" && state.chapter.key) return state.chapter.key;
  const current = state.rowSnapshot.byId[state.chapterId];
  return JSON.stringify([state.work, state.chapterId, current?.revision ?? "", state.bodyEpoch]);
}
