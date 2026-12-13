/**
 * 外壳动作：启动、选目标、写作文件夹、新建作品/文章、创作搭档会话（发送/纠偏/分叉/压缩）。
 */
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { canLeaveEdit, type EditorGuardSnapshot } from "../features/writing/guard";
import type { ModelsInput, PublicSettings, SettingsPatch } from "../../shared/settings";
import { bindingFor } from "../../shared/roles";
import type { CognitivePhaseId, ContextMention, Focus, Target } from "../../shared/views";
import { askConfirm } from "./confirm";
import { loadChat, sendMessage as sendChatMessage } from "./chat-actions";
import { chatStore, emptyChat } from "./chatStore";
import { desktop } from "./desktop";
import { openInspector, setCompanionDrawer, setDock } from "./layout";
import { getCachedPlan, invalidateResourceCache } from "./resourceCache";
import {
  desktopStore,
  isCompactViewport,
  sameTarget,
  scopeKey,
  type AppRoute,
  type CreateKind,
} from "./store";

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
    if (current.dirty) current.discard();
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

let refreshSeq = 0;
export async function refreshTargets(): Promise<void> {
  const seq = ++refreshSeq;
  const { workspace } = desktopStore.get();
  const targets = workspace?.configured ? await desktop.targets() : [];
  // 书架可能在切换作品期间完成刷新，不能把请求开始时的选中项写回。
  if (seq !== refreshSeq || workspace !== desktopStore.get().workspace) return;
  const { selected } = desktopStore.get();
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
    route: { kind: "hub" },
    pendingPatch: null,
    adoptedUndo: null,
    activeChapterDoc: null,
    writingProfileOpen: false,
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

export const openDock = () => openInspector("assistant");
export const openSettings = (tab = desktopStore.get().settingsTab) =>
  set({ settingsOpen: true, settingsTab: tab });
export const startCreate = (creating: CreateKind) => set({ creating });

export function toggleCompanionDrawer(force?: boolean): void {
  if (force !== undefined) {
    setCompanionDrawer(force);
    return;
  }
  const cur = desktopStore.get();
  if (cur.dockOpen && cur.inspectorTab !== "assistant") {
    setDock(false);
    return;
  }
  setCompanionDrawer(true);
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
      await navigate(
        {
          kind: "act-read",
          request: {
            title: hit.title,
            goal: hit.goal,
            actId: hit.id,
            volume: vol.volume,
            startChapter: hit.startChapter,
            endChapter: hit.endChapter,
          },
        },
        { guard: false },
      );
      return;
    }
  }
  const start = Math.max(1, pos - 2);
  await navigate(
    {
      kind: "act-read",
      request: {
        title: C.outlineBoard.chapterRange(start, start + 5),
        startChapter: start,
        endChapter: start + 5,
      },
    },
    { guard: false },
  );
}

export async function openCompare(chapter: string, candidateId?: string): Promise<void> {
  const target = desktopStore.get().selected?.target;
  if (!target || !chapter) return;
  await navigate({
    kind: "compare",
    request: { target, chapter, ...(candidateId ? { candidateId } : {}) },
  });
}

// ── 统一路由与目标选择 ───────────────────────────────────────────────────────

let selectSeq = 0;

function sameRoute(a: AppRoute, b: AppRoute): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "hub" || a.kind === "library" || a.kind === "board") return true;
  if (a.kind === "writing" && b.kind === "writing") return a.chapterId === b.chapterId;
  if (a.kind === "bible" && b.kind === "bible") return a.tab === b.tab;
  if (a.kind === "act-read" && b.kind === "act-read") {
    return (
      a.request.actId === b.request.actId &&
      a.request.startChapter === b.request.startChapter &&
      a.request.endChapter === b.request.endChapter &&
      a.request.title === b.request.title
    );
  }
  if (a.kind === "compare" && b.kind === "compare") {
    return (
      sameTarget(a.request.target, b.request.target) &&
      a.request.chapter === b.request.chapter &&
      a.request.candidateId === b.request.candidateId
    );
  }
  return false;
}

export async function navigate(next: AppRoute, opts?: { guard?: boolean }): Promise<boolean> {
  const cur = desktopStore.get();
  const normalized: AppRoute =
    next.kind === "writing" && next.chapterId && next.chapterId === cur.focus.chapter
      ? { kind: "writing" }
      : next;
  if (sameRoute(cur.route, normalized)) return true;
  if (opts?.guard !== false && !(await canLeave())) return false;
  set({
    route: normalized,
    ...(normalized.kind === "hub" || normalized.kind === "library" ? { zenMode: false } : {}),
    ...(normalized.kind === "compare" && isCompactViewport() ? { dockOpen: false } : {}),
  });
  return true;
}

export async function select(target: Target, focus: Focus = {}, guard = true): Promise<void> {
  const current = desktopStore.get().selected;
  if (current && scopeKey(current.target) === scopeKey(target)) {
    const prevFocus = desktopStore.get().focus;
    const focusChanged =
      (focus.chapter && focus.chapter !== prevFocus.chapter) ||
      (focus.article && focus.article !== prevFocus.article);
    if (guard && focusChanged) {
      const seq = ++selectSeq;
      if (!(await canLeave())) return;
      if (seq !== selectSeq) return;
    }
    const mergedFocus: Focus = { ...prevFocus, ...focus };
    set({
      focus: mergedFocus,
      route: { kind: "writing", ...(focus.chapter ? { chapterId: focus.chapter } : {}) },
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
    route: { kind: "writing", ...(focus.chapter ? { chapterId: focus.chapter } : {}) },
    newChapterOpen: false,
    chapters: [],
    articles: [],
    articlesLoading: false,
    articlesError: null,
    stagedChapters: {},
    pendingPatch: null,
    adoptedUndo: null,
    activeChapterDoc: null,
    writingProfileOpen: false,
  });
  await loadChat(item.target);
}

export async function createWork(input: {
  openingPace?: "slow" | "fast" | "steady";
  opening?: string;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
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
  upload?: string;
  sourcePath: string;
  sourceKind: "single_txt" | "folder";
  onDuplicate?: "refuse" | "suffix" | "sequential";
  prefaceMode?: "file" | "merge-into-first" | "skip";
  stripNotes?: boolean;
  allowEmpty?: boolean;
}) {
  const root = desktopStore.get().workspace?.roots.fanqie;
  if (!root) return null;
  return desktop.workbench("fanqie.work.previewLegacy", { root, ...input });
}

export async function importLegacyWork(input: {
  snapshotId?: string;
  title: string;
  sourcePath: string;
  sourceKind: "single_txt" | "folder";
  grade: "economy" | "standard" | "premium";
  chapterStatus?: "drafted" | "final";
  onDuplicate?: "refuse" | "suffix" | "sequential";
  prefaceMode?: "file" | "merge-into-first" | "skip";
  stripNotes?: boolean;
  allowEmpty?: boolean;
  publishedThrough?: string;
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
    title: input.title?.trim(),
  });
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
  options?: { openDock?: boolean; cognitivePhase?: CognitivePhaseId },
): Promise<boolean> {
  if (!modelReady(desktopStore.get().settings)) {
    notify({ tone: "warning", text: C.agent.noModel });
    return false;
  }
  if (chatStore.get().busy) {
    notify({ tone: "info", text: C.agent.busyGuard });
    return false;
  }
  if (options?.openDock !== false) openInspector("assistant");
  return sendChatMessage(prompt, skillCommand, options?.cognitivePhase);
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
  setCognitivePhase,
  steerAssistant,
  stopAssistant,
  switchBranch,
} from "./chat-actions";
