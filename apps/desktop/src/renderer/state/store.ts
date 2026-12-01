/** 应用外壳状态：一个 store，组件经 useDesktop 选择各自需要的字段。 */
import type { PublicSettings } from "../../shared/settings";
import type {
  AppStateView,
  Focus,
  RunningRow,
  RunSummary,
  Target,
  TargetItem,
  WorkspaceStatus,
} from "../../shared/views";
import { createStore, useStoreSelector } from "./createStore";

export type DockTab = "assistant" | "pipeline" | "chapter";
export type MainView = "hub" | "writing" | "board" | "bible" | "warehouse";
export type SettingsTab = "models" | "engine" | "appearance" | "workspace" | "about";
export type CreateKind = "fanqie" | "toutiao";

/** 写作区数据变化的计数；收到 workspace.changed 时按范围加一，写作区据此重读。 */
export interface Revisions {
  rows: number;
  chapter: number;
  bible: number;
  article: number;
  draft: number;
  profiles: number;
  library: number;
}

export interface DesktopState {
  boot: "loading" | "ready" | "error";
  bootError: string;
  app: AppStateView | null;
  settings: PublicSettings | null;
  workspace: WorkspaceStatus | null;
  targets: TargetItem[];
  selected: TargetItem | null;
  focus: Focus;
  running: RunningRow[];
  revisions: Revisions;
  view: MainView;
  dockTab: DockTab;
  dockOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  onboarding: boolean;
  creating: CreateKind | null;
  /** 全局命令面板（Ctrl/Cmd+K）开关。 */
  paletteOpen: boolean;
  /** 专注写作模式（Ctrl+\，隐藏左栏与右栏，稿纸居中）。 */
  zenMode: boolean;
  /** 写作区双栏参考开关（番茄：大纲/设定/卡片；头条：立项/来源/质检）。 */
  splitRefOpen: boolean;
  /** 跨视图请求跳转的章节 id（由 FanqieWorkspace 消费后清空）。 */
  jumpChapterId: string;
  /** 流水线面板请求预填的章节（来自写作区“发起流水线”）。 */
  pipelineChapter: string;
  /** 流水线面板请求预填的任务类型（来自章节快捷操作）。 */
  pipelineKind: string;
  /** 当前番茄作品的章节（右栏流水线选章、设定集巡检范围、仪表盘真实填充进度共用）。 */
  chapters: { id: string; title: string; status: string; wordCount: number }[];
  /** 仍在进行（运行 / 暂停 / 失败可重试 / 等你决定）的流水线，顶栏胶囊与全局进度轨共用。 */
  runs: RunSummary[];
  /** 中栏对照视图：正式稿 vs 候选稿；null 表示关闭。 */
  compare: CompareRequest | null;
  /** ≥1280px 时右栏是否把流水线与助手上下双卡同屏显示。 */
  dockSplit: boolean;
  /** 最近一次本地保存时间（HH:mm），供左栏底部静默展示。 */
  lastSavedAt: string;
  /** 采纳候选稿后的可撤销快照：点击“撤销采纳”即可恢复采纳前正文。 */
  adoptedUndo: AdoptedUndo | null;
  /** 助手任务单同步到流水线表单的待填充草稿（消费后清空）。 */
  pendingBrief: PendingBrief | null;
  /** 助手提出的行内局部改写建议（非破坏性，供编辑器对照/采纳）。 */
  pendingPatch: PendingPatch | null;
  /** 当前运行中流水线阶段的实时输出尾段预览。 */
  runStream: RunStreamState | null;
}

export interface RunStreamState {
  runId: string;
  stageId: string;
  text: string;
}

export interface PendingBrief {
  chapterId?: string;
  goal?: string;
  beats?: string;
  keep?: string;
  avoid?: string;
}

export interface PendingPatch {
  chapterId: string;
  quote: string;
  replacement: string;
  rationale: string;
}

export interface AdoptedUndo {
  target: Target;
  chapter: string;
  title: string;
  body: string;
}

export interface CompareRequest {
  target: Target;
  runId: string;
  chapter: string;
}

export const initialRevisions: Revisions = {
  rows: 0,
  chapter: 0,
  bible: 0,
  article: 0,
  draft: 0,
  profiles: 0,
  library: 0,
};

export const desktopStore = createStore<DesktopState>({
  boot: "loading",
  bootError: "",
  app: null,
  settings: null,
  workspace: null,
  targets: [],
  selected: null,
  focus: {},
  running: [],
  revisions: initialRevisions,
  view: "hub",
  dockTab: "assistant",
  dockOpen: true,
  settingsOpen: false,
  settingsTab: "models",
  onboarding: false,
  creating: null,
  paletteOpen: false,
  zenMode: false,
  splitRefOpen: false,
  jumpChapterId: "",
  pipelineChapter: "",
  pipelineKind: "",
  chapters: [],
  runs: [],
  compare: null,
  dockSplit: true,
  lastSavedAt: "",
  adoptedUndo: null,
  pendingBrief: null,
  pendingPatch: null,
  runStream: null,
});

export function useDesktop<R>(selector: (state: DesktopState) => R): R {
  return useStoreSelector(desktopStore, selector);
}

/** 作用域键：同一目标（模式 + 路径 + 子项）同一个键。 */
export function scopeKey(target: Target | null | undefined): string {
  return target ? JSON.stringify([target.mode, target.path, target.subId ?? ""]) : "";
}

export function sameTarget(a: Target | null | undefined, b: Target | null | undefined): boolean {
  return scopeKey(a) === scopeKey(b);
}

/** 末级目录名（兼容 Windows 与 POSIX 分隔符）。 */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

/** 在父目录下拼接子目录，沿用父路径里的分隔符。 */
export function joinPath(parent: string, child: string): string {
  const sep = parent.includes("\\") && !parent.includes("/") ? "\\" : "/";
  return parent.replace(/[\\/]+$/, "") + sep + child;
}
