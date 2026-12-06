/**
 * 外壳动作（V4.0 Agent-Native）：启动、选目标、写作文件夹、新建作品/文章、Agent 会话（发送/纠偏/分叉/压缩）。
 */
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { canLeaveEdit, type EditorGuardSnapshot } from "../features/writing/guard";
import type { ModelsInput, PublicSettings, SettingsPatch } from "../../shared/settings";
import { bindingFor } from "../../shared/roles";
import type { ContextMention, Focus, Target } from "../../shared/views";
import { askConfirm } from "./confirm";
import { loadChat, sendMessage as sendChatMessage } from "./chat-actions";
import { chatStore, emptyChat } from "./chatStore";
import { desktop } from "./desktop";
import { getCachedPlan, invalidateResourceCache } from "./resourceCache";
import { desktopStore, isCompactViewport, scopeKey, type CreateKind, type MainView } from "./store";

const set = desktopStore.set;

/** 主模型（primary）已绑定到一条连接，Agent 指挥舱才能调用模型。 */
export function modelReady(settings: PublicSettings | null): boolean {
  if (!settings) return false;
  const binding = bindingFor(settings.models.roles, "primary");
  if (!binding) return false;
  const connection = settings.models.connections.find((c) => c.id === binding.connection);
  return Boolean(connection && (connection.keyless || connection.configured));
}

// ── 未保存修改守卫 ───────────────────────────────────────────────────────────

let editor: EditorGuardSnapshot | null = null;

export function trackEditor(snapshot: EditorGuardSnapshot | null): void {
  editor = snapshot;
  const nextDirty = Boolean(snapshot?.dirty);
  const curFocus = desktopStore.get().focus;
  if (Boolean(curFocus.dirty) !== nextDirty) {
    set({ focus: { ...curFocus, dirty: nextDirty } });
  }
}

export function hasUnsavedChanges(): boolean {
  return Boolean(editor && (editor.dirty || editor.saving));
}

export async function canLeave(): Promise<boolean> {
  const ok = await canLeaveEdit(
    editor,
    (message) => askConfirm(message),
    () => notify({ tone: "warning", text: C.shell.savingBlocked }),
  );
  if (ok && editor) {
    const current = editor;
    editor = null;
    current.discard();
  }
  return ok;
}

// ── 启动与外壳 ───────────────────────────────────────────────────────────────

export async function boot(): Promise<void> {
  set({ boot: "loading", bootError: "" });
  const app = await desktop.state();
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const forceOnboarding = params?.get("onboarding") === "1";
  const skipOnboarding = params?.get("autostart") === "1";
  const isElectron = typeof window !== "undefined" && Boolean(window.zhizhangBridge);
  const dismissedOnboarding =
    typeof window !== "undefined" &&
    (() => {
      try {
        return window.localStorage?.getItem("zz.onboarding.dismissed.v1") === "1";
      } catch {
        return false;
      }
    })();
  const needsOnboarding = forceOnboarding
    ? true
    : skipOnboarding
      ? !app.workspace.configured
      : isElectron
        ? !app.workspace.configured || (!modelReady(app.settings) && !dismissedOnboarding)
        : !app.workspace.configured;
  set({
    app,
    settings: app.settings,
    workspace: app.workspace,
    onboarding: needsOnboarding,
  });
  if (app.settingsIssue) {
    notify({ tone: "warning", text: C.shell.settingsIssue, detail: app.settingsIssue.message });
  }
  if (app.workspace.configured) await refreshTargets();
  set({ boot: "ready" });
  const last = app.recent[0];
  if (last && app.workspace.configured) await select(last.target).catch(() => undefined);
}

export async function refreshTargets(): Promise<void> {
  const { workspace, selected } = desktopStore.get();
  const targets = workspace?.configured ? await desktop.targets() : [];
  const nextSelected = selected
    ? (targets.find((t) => scopeKey(t.target) === scopeKey(selected.target)) ?? selected)
    : null;
  set({ targets, ...(selected ? { selected: nextSelected } : {}) });
}

export async function chooseWorkspace(): Promise<boolean> {
  if (!(await canLeave())) return false;
  const workspace = await desktop.chooseWorkspace();
  if (!workspace) return false;
  set({
    workspace,
    selected: null,
    focus: {},
    chapters: [],
    articles: [],
    articlesLoading: false,
    articlesError: null,
    stagedChapters: {},
    compare: null,
    pendingPatch: null,
    adoptedUndo: null,
  });
  chatStore.set(emptyChat);
  await refreshTargets();
  return true;
}

export async function takeOverWorkspace(): Promise<void> {
  const owner = desktopStore.get().workspace?.owner;
  if (!owner || !(await askConfirm(C.shell.takeOverConfirm(owner)))) return;
  set({ workspace: await desktop.takeOverWorkspace(owner) });
}

export const openDock = () => set({ dockOpen: true });
export const openSettings = (tab = desktopStore.get().settingsTab) =>
  set({ settingsOpen: true, settingsTab: tab });
export const startCreate = (creating: CreateKind) => set({ creating });

export function toggleCompanionDrawer(force?: boolean): void {
  const cur = desktopStore.get();
  const next = force ?? !cur.splitRefOpen;
  const narrow = typeof window !== "undefined" && window.innerWidth < 1360;
  set({
    splitRefOpen: next,
    ...(next && narrow ? { dockOpen: false } : {}),
  });
}

export function addFocusMention(mention: ContextMention): void {
  const cur = desktopStore.get().focus;
  const existing = cur.mentions ?? [];
  if (existing.some((m) => m.kind === mention.kind && m.id === mention.id)) return;
  set({
    focus: {
      ...cur,
      mentions: [...existing.slice(-7), mention],
    },
  });
}

export async function openActReadForPosition(workPath: string, pos: number): Promise<void> {
  if (!(await canLeave())) return;
  const plan = await getCachedPlan(workPath).catch(() => ({
    volumes: [],
    outlines: [],
  }));
  for (const vol of plan.volumes) {
    const hit = vol.acts.find((a) => pos >= a.startChapter && pos <= a.endChapter);
    if (hit) {
      set({
        view: "writing",
        compare: null,
        actRead: {
          title: hit.title,
          goal: hit.goal,
          actId: hit.id,
          volume: vol.volume,
          startChapter: hit.startChapter,
          endChapter: hit.endChapter,
        },
      });
      return;
    }
  }
  const start = Math.max(1, pos - 2);
  set({
    view: "writing",
    compare: null,
    actRead: {
      title: C.outlineBoard.chapterRange(start, start + 5),
      startChapter: start,
      endChapter: start + 5,
    },
  });
}

export async function openCompare(chapter: string, candidateId?: string): Promise<void> {
  const target = desktopStore.get().selected?.target;
  if (!target || !chapter) return;
  if (!(await canLeave())) return;
  set({
    compare: { target, chapter, ...(candidateId ? { candidateId } : {}) },
    actRead: null,
    view: "writing",
    ...(isCompactViewport() ? { dockOpen: false } : {}),
  });
}

// ── 目标选择 ─────────────────────────────────────────────────────────────────

let selectSeq = 0;

export async function switchView(
  view: MainView,
  opts?: { jumpChapterId?: string; jumpBibleTab?: string },
): Promise<boolean> {
  const cur = desktopStore.get();
  if (
    cur.view === view &&
    !cur.compare &&
    !cur.actRead &&
    !opts?.jumpChapterId &&
    !opts?.jumpBibleTab
  ) {
    return true;
  }
  if (!(await canLeave())) return false;
  set({
    view,
    compare: null,
    actRead: null,
    ...(view === "hub" || view === "warehouse" ? { zenMode: false } : {}),
    ...(opts?.jumpChapterId ? { jumpChapterId: opts.jumpChapterId } : {}),
    ...(opts?.jumpBibleTab ? { jumpBibleTab: opts.jumpBibleTab } : {}),
  });
  return true;
}

export async function select(target: Target, focus: Focus = {}, guard = true): Promise<void> {
  const current = desktopStore.get().selected;
  if (current && scopeKey(current.target) === scopeKey(target)) {
    const prevFocus = desktopStore.get().focus;
    const mergedFocus: Focus = { ...prevFocus, ...focus };
    set({
      focus: mergedFocus,
      view: "writing",
      compare: null,
      ...(focus.chapter ? { jumpChapterId: focus.chapter } : {}),
    });
    return;
  }
  const seq = ++selectSeq;
  if (guard && !(await canLeave())) return;
  if (seq !== selectSeq) return;
  const item = await desktop.select(target);
  if (seq !== selectSeq) return;
  set({
    selected: item,
    focus,
    view: "writing",
    compare: null,
    actRead: null,
    newChapterOpen: false,
    chapters: [],
    articles: [],
    articlesLoading: false,
    articlesError: null,
    stagedChapters: {},
    pendingPatch: null,
    adoptedUndo: null,
    ...(focus.chapter ? { jumpChapterId: focus.chapter } : {}),
  });
  await loadChat(item.target);
}

export async function createWork(input: {
  title: string;
  premise: string;
  grade: "economy" | "standard" | "premium";
  scale?: "short" | "medium" | "long";
}) {
  const root = desktopStore.get().workspace?.roots.fanqie;
  if (!root) return;
  const { workPath } = await desktop.workbench("fanqie.work.create", { root, ...input });
  await refreshTargets();
  set({ creating: null });
  await select({ mode: "fanqie", path: workPath });
}

export async function previewLegacyWork(input: {
  sourcePath: string;
  sourceKind: "single_txt" | "folder";
}) {
  const root = desktopStore.get().workspace?.roots.fanqie;
  if (!root) return null;
  return desktop.workbench("fanqie.work.previewLegacy", { root, ...input });
}

export async function importLegacyWork(input: {
  title: string;
  sourcePath: string;
  sourceKind: "single_txt" | "folder";
  grade: "economy" | "standard" | "premium";
  chapterStatus?: "drafted" | "final";
}) {
  const root = desktopStore.get().workspace?.roots.fanqie;
  if (!root) return;
  const res = await desktop.workbench("fanqie.work.importLegacy", { root, ...input });
  await refreshTargets();
  set({ creating: null });
  notify({ tone: "success", text: C.create.importDone(res.chapterCount, res.totalWords) });
  await select({ mode: "fanqie", path: res.workPath });
}

export async function createArticle(input: { genre: string; driver: string; title?: string }) {
  const root = desktopStore.get().workspace?.roots.toutiao;
  if (!root) return;
  const { articleDir } = await desktop.workbench("toutiao.article.create", {
    root,
    genre: input.genre,
    driver: input.driver,
  });
  const title = input.title?.trim();
  if (title) {
    await desktop
      .workbench("toutiao.draft.save", { articleDir, title, body: "" })
      .catch(() => undefined);
  }
  await refreshTargets();
  set({ creating: null });
  await select({ mode: "toutiao", path: articleDir });
}

// ── 设置 ─────────────────────────────────────────────────────────────────────

export async function saveSettings(patch: SettingsPatch): Promise<PublicSettings> {
  const settings = await desktop.saveSettings(patch);
  set({ settings });
  return settings;
}

export async function saveModels(input: ModelsInput): Promise<PublicSettings> {
  const settings = await desktop.saveModels(input);
  set({ settings });
  return settings;
}

export async function resetSettings(): Promise<void> {
  if (!(await askConfirm({ message: C.settings.resetConfirm, danger: true }))) return;
  set({ settings: await desktop.resetSettings() });
  invalidateResourceCache("skills");
}

/** 统一的技能派发入口：集中校验模型就绪、忙态守卫、展开右栏指挥舱并发送消息。 */
export async function dispatchSkill(
  prompt: string,
  skillCommand?: string,
  options?: { openDock?: boolean },
): Promise<boolean> {
  if (!modelReady(desktopStore.get().settings)) {
    notify({ tone: "warning", text: C.agent.noModel });
    return false;
  }
  if (chatStore.get().busy) {
    notify({ tone: "info", text: C.agent.busyGuard });
    return false;
  }
  if (options?.openDock !== false) set({ dockOpen: true });
  return sendChatMessage(prompt, skillCommand);
}

// ── Agent 会话（由 chat-actions.ts 统一承载并再导出） ─────────────────────────

export {
  compactConversation,
  forkConversation,
  handoffConversation,
  loadChat,
  manageConversation,
  newConversation,
  openConversation,
  recordProposalDecision,
  refreshUsage,
  sendMessage,
  steerAssistant,
  stopAssistant,
  switchBranch,
} from "./chat-actions";
