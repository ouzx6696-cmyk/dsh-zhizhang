/**
 * 外壳动作（V4.0 Agent-Native）：启动、选目标、写作文件夹、新建作品/文章、Agent 会话（发送/纠偏/分叉/压缩）。
 */
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { canLeaveEdit, type EditorGuardSnapshot } from "@zhizhang/workbench/client";
import type { ModelsInput, PublicSettings, SettingsPatch } from "../../shared/settings";
import { bindingFor } from "../../shared/roles";
import type { Focus, Target } from "../../shared/views";
import { askConfirm } from "./confirm";
import { chatStore, emptyChat } from "./chatStore";
import { desktop } from "./desktop";
import { desktopStore, scopeKey, type CreateKind, type MainView } from "./store";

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
  const needsOnboarding = forceOnboarding
    ? true
    : skipOnboarding
      ? !app.workspace.configured
      : isElectron
        ? !app.workspace.configured || !modelReady(app.settings)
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

export function openCompare(chapter: string, candidateId?: string): void {
  const target = desktopStore.get().selected?.target;
  if (!target || !chapter) return;
  set({ compare: { target, chapter, ...(candidateId ? { candidateId } : {}) }, view: "writing" });
}

// ── 目标选择 ─────────────────────────────────────────────────────────────────

let selectSeq = 0;

export async function switchView(
  view: MainView,
  opts?: { jumpChapterId?: string },
): Promise<boolean> {
  const cur = desktopStore.get();
  if (cur.view === view && !cur.compare && !opts?.jumpChapterId) return true;
  if (!(await canLeave())) return false;
  set({
    view,
    compare: null,
    ...(opts?.jumpChapterId ? { jumpChapterId: opts.jumpChapterId } : {}),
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
    chapters: [],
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

export async function createArticle(input: { genre: string; driver: string }) {
  const root = desktopStore.get().workspace?.roots.toutiao;
  if (!root) return;
  const { articleDir } = await desktop.workbench("toutiao.article.create", { root, ...input });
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
  if (!(await askConfirm(C.settings.resetConfirm))) return;
  set({ settings: await desktop.resetSettings() });
}

// ── Agent 会话 ───────────────────────────────────────────────────────────────

function selectedTarget(): Target | null {
  return desktopStore.get().selected?.target ?? null;
}

function applyConversationView(
  view: Awaited<ReturnType<typeof desktop.sessionView>>,
  extra?: Partial<ReturnType<typeof chatStore.get>>,
): void {
  const activeBranchId =
    view.activeBranchId ?? view.branches.find((b) => b.active)?.id ?? view.branches[0]?.id ?? "";
  chatStore.set({
    conversationId: view.conversationId,
    activeLeafId: view.activeLeafId,
    activeBranchId,
    branches: view.branches,
    messages: view.messages,
    total: view.total,
    cacheTelemetry: view.cacheTelemetry,
    ...extra,
  });
}

let chatSeq = 0;

export async function loadChat(
  target: Target,
  options?: { conversationId?: string; leafId?: string; branchId?: string },
): Promise<void> {
  const scope = scopeKey(target);
  const seq = ++chatSeq;
  chatStore.set({ ...emptyChat, scope });
  const [view, conversations] = await Promise.all([
    desktop.sessionView(target, options ?? {}),
    desktop.conversations(target),
  ]);
  if (seq !== chatSeq || chatStore.get().scope !== scope) return;
  applyConversationView(view, {
    busy: view.busy,
    stream: view.stream,
    thinkingStream: view.thinkingStream ?? "",
    task: view.task ?? null,
    activeSubagents: view.activeSubagents,
    conversations,
  });
}

let localId = 0;

export async function sendMessage(text: string, skillCommand?: string): Promise<boolean> {
  const target = selectedTarget();
  const value = text.trim();
  if (!target || !value) return false;
  const focus = desktopStore.get().focus;
  const scope = scopeKey(target);
  const optimisticId = `local-${++localId}`;
  set({ dockOpen: true });
  chatStore.set((chat) => ({
    busy: true,
    ended: null,
    messages: [...chat.messages, { id: optimisticId, role: "user", text: value, at: Date.now() }],
    total: chat.total + 1,
  }));
  try {
    const { conversationId } = await desktop.send(target, {
      text: value,
      focus,
      ...(skillCommand ? { skillCommand } : {}),
    });
    if (chatStore.get().scope === scope) {
      chatStore.set({ conversationId });
    }
    return true;
  } catch (error) {
    if (chatStore.get().scope === scope) {
      chatStore.set((chat) => ({
        busy: false,
        messages: chat.messages.filter((m) => m.id !== optimisticId),
        total: Math.max(0, chat.total - 1),
      }));
    }
    throw error;
  }
}

export async function steerAssistant(text: string): Promise<boolean> {
  const target = selectedTarget();
  const value = text.trim();
  if (!target || !value) return false;
  const res = await desktop.steer(target, value);
  if (res.queued) {
    notify({ tone: "info", text: C.agent.steeredToast });
  }
  return res.queued;
}

export async function forkConversation(fromMessageId: string, label?: string): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const scope = scopeKey(target);
  const view = await desktop.fork(target, fromMessageId, label);
  if (chatStore.get().scope !== scope) return;
  applyConversationView(view);
  notify({ tone: "success", text: C.agent.forkDone });
}

export async function switchBranch(branchId: string): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  await loadChat(target, { conversationId: chatStore.get().conversationId, branchId });
}

export async function stopAssistant(): Promise<void> {
  const target = selectedTarget();
  if (target) await desktop.stop(target);
}

export async function newConversation(): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const item = await desktop.newConversation(target);
  await loadChat(target, { conversationId: item.id });
}

export async function openConversation(id: string): Promise<void> {
  const target = selectedTarget();
  if (target) await loadChat(target, { conversationId: id });
}

let usageSeq = 0;

export async function refreshUsage(): Promise<void> {
  const target = selectedTarget();
  if (!target) return;
  const scope = scopeKey(target);
  const seq = ++usageSeq;
  const usage = await desktop.contextUsage(target);
  if (seq !== usageSeq || chatStore.get().scope !== scope) return;
  chatStore.set({ usage, cacheTelemetry: usage.cacheTelemetry });
}

export async function compactConversation(): Promise<void> {
  const target = selectedTarget();
  if (!target || !(await askConfirm(C.agent.compactConfirm))) return;
  const result = await desktop.compact(target);
  notify({ tone: "success", text: C.agent.compacted(result.tokensBefore, result.tokensAfter) });
  await refreshUsage();
}
