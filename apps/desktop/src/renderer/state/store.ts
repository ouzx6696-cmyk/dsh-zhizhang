/** 应用外壳状态：统一管理工作区、当前作品/视图、Agent 指挥舱与沙箱暂存态。 */
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import type { PublicSettings } from "../../shared/settings";
import type { AppStateView, Focus, Target, TargetItem, WorkspaceStatus } from "../../shared/views";
import { BREAKPOINTS, defaultShelfOpen, viewportWidth } from "./breakpoints";
import { createStore, useStoreSelector, useStoreShallow } from "./createStore";

export { isCompactViewport } from "./breakpoints";

export type AppRoute =
  | { kind: "hub" }
  | { kind: "library" }
  | { kind: "writing"; chapterId?: string }
  | { kind: "act-read"; request: ActReadRequest }
  | { kind: "compare"; request: CompareRequest }
  | { kind: "board" }
  | { kind: "bible"; tab?: string };
export type SettingsTab = "models" | "engine" | "appearance" | "workspace" | "about";
export type CreateKind = "fanqie" | "toutiao";
export type CompanionTab = "chapter" | "bible" | "history" | "preflight";
export type InspectorTab = "assistant" | "context" | "preflight" | "history";

export interface ActiveChapterSnapshot {
  workPath: string;
  chapterId: string;
  position: number;
  title: string;
  body: string;
  revision: string;
  status: string;
  wordCount: number;
  pace?: import("@zhizhang/fanqie/studio").BookPace;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
}

export interface ActReadRequest {
  title: string;
  goal?: string;
  actId?: string;
  volume?: number;
  startChapter: number;
  endChapter: number;
}

/** 写作区数据变化的计数；收到 workspace.changed 时按范围加一，写作区据此重读。 */
export interface Revisions {
  rows: number;
  chapter: number;
  bible: number;
  article: number;
  draft: number;
  skills: number;
  library: number;
}

export interface PendingPatch {
  chapterId?: string;
  articleId?: string;
  quote: string;
  replacement: string;
  rationale: string;
}

export interface AdoptedUndo {
  afterRevision: string;
  target: Target;
  chapter: string;
  title: string;
  body: string;
}

/** 解耦后的候选稿对照请求：直接指向作品与章节，不再绑定旧 RunRecord。 */
export interface CompareRequest {
  target: Target;
  chapter: string;
  candidateId?: string;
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
  revisions: Revisions;
  route: AppRoute;
  /** 右侧统一伴写栏（助手 / 资料 / 出稿 / 版本）。 */
  dockOpen: boolean;
  /** 统一右栏当前激活标签。 */
  inspectorTab: InspectorTab;
  /** 左侧目录（作品与章节目录）。 */
  shelfOpen: boolean;
  /** 兼容保留字段（Narrow 档不自动恢复）。 */
  shelfYielded: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  onboarding: boolean;
  creating: CreateKind | null;
  paletteOpen: boolean;
  zenMode: boolean;
  splitRefOpen: boolean;
  companionTab: CompanionTab;
  newChapterOpen: boolean;
  writingProfileOpen: boolean;
  /** 当前番茄章节的实时快照，供统一右栏（资料/出稿/版本）与本书写法弹窗共享。 */
  activeChapterDoc: ActiveChapterSnapshot | null;
  /** 当前番茄作品的章节列表（左栏、@ 引用、设定集巡检与看板共用）。 */
  chapters: { position: number; id: string; title: string; status: string; wordCount: number }[];
  /** 当前头条工作区的文章列表（由左栏书架直接渲染）。 */
  articles: ArticleRowView[];
  articlesLoading: boolean;
  articlesError: string | null;
  /** 已在沙箱中暂存候选稿的章节 id → 最新 candidateId（用于左栏赭石色小点与顶栏对照切换）。 */
  stagedChapters: Record<string, string>;
  /** 最近一次本地保存时间（HH:mm），供左栏底部静默展示。 */
  lastSavedAt: string;
  /** 采纳候选稿后的可撤销快照。 */
  adoptedUndo: AdoptedUndo | null;
  /** Agent 提出的行内局部改写建议（非破坏性，支持番茄与头条）。 */
  pendingPatch: PendingPatch | null;
  /** 当前番茄章节的轨 1 卫生红线摘要（1ms 本地计算，供 Agent 跨态提示与伴写红点共用）。 */
  chapterTrack1: { chapterId: string; count: number; codes: string[]; lines: number[] } | null;
  /** 稿纸/编辑器一次性行号定位意图（由伴写出稿自检点击行号触发）。 */
  jumpLine: { line: number; nonce: number } | null;
}

export const initialRevisions: Revisions = {
  rows: 0,
  chapter: 0,
  bible: 0,
  article: 0,
  draft: 0,
  skills: 0,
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
  revisions: initialRevisions,
  route: { kind: "hub" },
  dockOpen: viewportWidth() >= BREAKPOINTS.standard,
  inspectorTab: "assistant",
  shelfOpen: defaultShelfOpen(),
  shelfYielded: false,
  settingsOpen: false,
  settingsTab: "models",
  onboarding: false,
  creating: null,
  paletteOpen: false,
  zenMode: false,
  splitRefOpen: false,
  companionTab: "chapter",
  newChapterOpen: false,
  writingProfileOpen: false,
  activeChapterDoc: null,
  chapters: [],
  articles: [],
  articlesLoading: false,
  articlesError: null,
  stagedChapters: {},
  lastSavedAt: "",
  adoptedUndo: null,
  pendingPatch: null,
  chapterTrack1: null,
  jumpLine: null,
});

export function useDesktop<R>(selector: (state: DesktopState) => R): R {
  return useStoreSelector(desktopStore, selector);
}

export function useDesktopShallow<R extends Record<string, unknown>>(
  selector: (state: DesktopState) => R,
): R {
  return useStoreShallow(desktopStore, selector);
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
