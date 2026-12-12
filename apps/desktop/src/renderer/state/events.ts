/** 主进程推送分派：按 kind 穷尽处理，流式增量按帧合并后再写入 chat store。 */
import { DESKTOP_COPY as C, ERROR_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import type { DesktopEvent, NoticeCode, SessionEvent } from "../../shared/events";
import { chatStore } from "./chatStore";
import { loadChat, refreshTargets, select } from "./controller";
import { desktop } from "./desktop";
import { invalidateResourceCache } from "./resourceCache";
import { desktopStore, scopeKey } from "./store";
import { notifyError } from "../format";

const set = desktopStore.set;

function noticeText(code: NoticeCode): string {
  switch (code) {
    case "settings.reset":
      return C.notice.settingsReset;
    case "workspace.taken_over":
      return C.notice.takenOver;
    case "backup.done":
      return C.notice.backupDone;
    default:
      return ERROR_COPY[code];
  }
}

const STREAM_FLUSH_MS = 55;

function createStreamBuffer() {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let frame = 0;
  let pendingText = "";
  let pendingThinking = "";
  let streamKey = "";
  const flush = () => {
    frame = 0;
    const text = pendingText;
    const thinking = pendingThinking;
    const key = streamKey;
    pendingText = "";
    pendingThinking = "";
    const current = chatStore.get();
    if (current.busy && `${current.scope}#${current.conversationId}` === key) {
      chatStore.set((chat) => ({
        ...(text ? { stream: chat.stream + text } : {}),
        ...(thinking ? { thinkingStream: chat.thinkingStream + thinking } : {}),
      }));
    }
  };
  const schedule = (nextKey: string) => {
    if (nextKey !== streamKey) {
      pendingText = "";
      pendingThinking = "";
      streamKey = nextKey;
    }
    if (timer || frame) return;
    timer = setTimeout(() => {
      timer = null;
      frame = requestAnimationFrame(flush);
    }, STREAM_FLUSH_MS);
  };
  return {
    pushText(nextKey: string, delta: string) {
      if (!delta) return;
      schedule(nextKey);
      pendingText += delta;
    },
    pushThinking(nextKey: string, delta: string) {
      if (!delta) return;
      schedule(nextKey);
      pendingThinking += delta;
    },
    clear() {
      if (timer) clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      timer = null;
      frame = 0;
      pendingText = "";
      pendingThinking = "";
      streamKey = "";
    },
  };
}

function updateBackgroundBusy(conversationId: string, busy: boolean): void {
  const { conversations } = chatStore.get();
  const i = conversations.findIndex((item) => item.id === conversationId);
  if (i < 0 || conversations[i].busy === busy) return;
  const next = conversations.slice();
  next[i] = { ...next[i], busy };
  chatStore.set({ conversations: next });
}

function handleSession(
  event: SessionEvent,
  conversationId: string,
  scope: string,
  stream: ReturnType<typeof createStreamBuffer>,
) {
  const chat = chatStore.get();
  if (chat.conversationId && chat.conversationId !== conversationId) {
    if (event.type === "busy") updateBackgroundBusy(conversationId, event.busy);
    else if (event.type === "end") updateBackgroundBusy(conversationId, false);
    return;
  }
  if (!chat.conversationId && !chat.busy) return;
  const streamKey = `${scope}#${conversationId}`;
  switch (event.type) {
    case "busy":
      if (!event.busy) stream.clear();
      chatStore.set((current) => ({
        busy: event.busy,
        ...(event.busy ? { ended: null, liveSkills: [], liveArtifacts: [] } : {}),
        conversations: current.conversations.map((item) =>
          item.id === conversationId ? { ...item, busy: event.busy } : item,
        ),
      }));
      return;
    case "text_delta":
      if (!chat.busy) return;
      stream.pushText(streamKey, event.delta);
      return;
    case "thinking_delta":
      if (!chat.busy) return;
      stream.pushThinking(streamKey, event.delta);
      return;
    case "stream_reset":
      stream.clear();
      chatStore.set({ stream: "", thinkingStream: "" });
      return;
    case "message_end":
      stream.clear();
      chatStore.set((current) => {
        const exists = current.messages.some((m) => m.id === event.message.id);
        const nextBranches = current.branches.map((b) =>
          b.id === current.activeBranchId || (!current.activeBranchId && b.active)
            ? { ...b, leafId: event.message.id, at: event.message.at, active: true }
            : b,
        );
        return {
          messages: [...current.messages.filter((m) => m.id !== event.message.id), event.message],
          activeLeafId: event.message.id,
          branches: nextBranches,
          total: exists ? current.total : current.total + 1,
          stream: "",
          thinkingStream: "",
          activeSubagents: [],
          liveSkills: [],
          liveArtifacts: [],
          ...(event.message.cacheTelemetry ? { cacheTelemetry: event.message.cacheTelemetry } : {}),
        };
      });
      return;
    case "tool":
      if (!chat.busy) return;
      chatStore.set({ tool: event.phase === "start" ? event.name : "" });
      return;
    case "skill_loaded":
      if (!chat.busy) return;
      chatStore.set((current) => ({
        liveSkills: current.liveSkills.includes(event.skillId)
          ? current.liveSkills
          : [...current.liveSkills, event.skillId],
      }));
      return;
    case "subagent":
      if (!chat.busy) return;
      chatStore.set((current) => {
        const rest = current.activeSubagents.filter((item) => item.id !== event.trace.id);
        return { activeSubagents: [...rest, event.trace] };
      });
      return;
    case "artifact_staged":
      if (!chat.busy) return;
      chatStore.set((current) => ({
        liveArtifacts: [
          ...current.liveArtifacts.filter((item) => item.id !== event.artifact.id),
          event.artifact,
        ],
      }));
      if (event.artifact.kind === "candidate" && event.artifact.chapterId) {
        const chapterId = event.artifact.chapterId;
        const candId = event.artifact.candidateId ?? event.artifact.id;
        set((state) => ({
          stagedChapters: { ...state.stagedChapters, [chapterId]: candId },
        }));
      }
      return;
    case "cache_stats":
      chatStore.set({ cacheTelemetry: event.telemetry });
      return;
    case "steered":
      chatStore.set((current) => ({
        messages: [
          ...current.messages,
          {
            id: `local-steer-${Date.now()}`,
            role: "user",
            text: `${C.agent.steeredPrefix}${event.text}`,
            at: Date.now(),
          },
        ],
        total: current.total + 1,
      }));
      return;
    case "task":
      chatStore.set({ task: event.task });
      return;
    case "compacted":
      notify({ tone: "info", text: C.agent.compacted(event.tokensBefore, event.tokensAfter) });
      return;
    case "phase_changed":
      chatStore.set({
        cognitivePhase: event.phase,
        cognitivePhaseLabel: event.label,
        ...(event.phase !== "edit" ? { revisionCapReached: false } : {}),
      });
      return;
    case "revision_guard":
      chatStore.set({
        revisionRound: event.round,
        maxRevisionRounds: event.maxRounds,
        revisionCapReached: event.capReached,
      });
      if (event.capReached) {
        notify({ tone: "info", text: C.agent.revisionCapNotice(event.round, event.maxRounds) });
      }
      return;
    case "end":
      stream.clear();
      chatStore.set((current) => ({
        busy: false,
        stream: "",
        thinkingStream: "",
        tool: "",
        activeSubagents: [],
        ended: {
          reason: event.reason,
          ...(event.error ? { message: ERROR_COPY[event.error.code] } : {}),
        },
        conversations: current.conversations.map((item) =>
          item.id === conversationId ? { ...item, busy: false } : item,
        ),
      }));
      if (event.error)
        notify({ tone: "danger", text: ERROR_COPY[event.error.code], detail: event.error.message });
      return;
    default: {
      const never: never = event;
      return never;
    }
  }
}

/** 订阅主进程事件；返回取消函数。 */
export function subscribeDesktopEvents(): () => void {
  const stream = createStreamBuffer();
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefreshTargets = () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      refreshTargets().catch(notifyError);
    }, 150);
  };
  const unsubscribe = desktop.subscribe((event: DesktopEvent) => {
    const selected = desktopStore.get().selected?.target ?? null;
    switch (event.kind) {
      case "running":
        return;
      case "session": {
        const scope = scopeKey(event.target);
        if (scope !== chatStore.get().scope) return;
        handleSession(event.event, event.conversationId, scope, stream);
        return;
      }
      case "workspace.changed": {
        invalidateResourceCache(event.scope);
        const sameMode = selected?.mode === event.target.mode;
        const relevant =
          event.scope === "library" ||
          event.scope === "skills" ||
          (selected !== null &&
            (scopeKey(selected) === scopeKey(event.target) ||
              (sameMode && event.target.mode === "toutiao")));
        const now = new Date().toLocaleTimeString("zh-CN", {
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
        });
        if (relevant) {
          set((state) => ({
            lastSavedAt: now,
            revisions: { ...state.revisions, [event.scope]: state.revisions[event.scope] + 1 },
          }));
        }
        if (event.scope === "rows" || event.scope === "article" || event.scope === "bible") {
          scheduleRefreshTargets();
        }
        return;
      }
      case "workspace.status":
        invalidateResourceCache();
        set({ workspace: event.status });
        scheduleRefreshTargets();
        return;
      case "navigate": {
        let navTarget = event.target;
        if (event.target.mode === "toutiao" && event.focus?.article) {
          const ttRoot = desktopStore.get().workspace?.roots.toutiao;
          const tail = event.target.path.replace(/\\/g, "/").split("/").pop();
          if (ttRoot && tail !== event.focus.article) {
            const sep = ttRoot.includes("\\") ? "\\" : "/";
            navTarget = {
              mode: "toutiao",
              path: `${ttRoot.replace(/[\\/]+$/, "")}${sep}${event.focus.article}`,
            };
          }
        }
        select(navTarget, event.focus ?? {})
          .then(() => {
            const openCompareView =
              Boolean(event.focus?.chapter) &&
              (event.focus?.source === "split" ||
                event.focus?.source === "candidate" ||
                Boolean(event.focus?.candidate));
            if (openCompareView && event.focus?.chapter) {
              set({
                route: {
                  kind: "compare",
                  request: {
                    target: navTarget,
                    chapter: event.focus.chapter,
                    ...(event.focus.candidate ? { candidateId: event.focus.candidate } : {}),
                  },
                },
              });
            }
          })
          .catch(notifyError);
        return;
      }
      case "assistant.patch":
        if (!selected || scopeKey(selected) !== scopeKey(event.target)) return;
        set({ pendingPatch: event.patch });
        return;
      case "updates":
        set((state) => ({ app: state.app ? { ...state.app, updates: event.status } : null }));
        return;
      case "notice":
        notify({
          tone: event.code === "backup.done" ? "success" : "info",
          text: noticeText(event.code),
          detail: event.message,
        });
        return;
      default: {
        const never: never = event;
        return never;
      }
    }
  });
  const onSseReconnect = () => {
    invalidateResourceCache();
    set((state) => ({
      revisions: {
        rows: state.revisions.rows + 1,
        chapter: state.revisions.chapter + 1,
        bible: state.revisions.bible + 1,
        article: state.revisions.article + 1,
        draft: state.revisions.draft + 1,
        skills: state.revisions.skills + 1,
        library: state.revisions.library + 1,
      },
    }));
    scheduleRefreshTargets();
    const selected = desktopStore.get().selected?.target;
    const chat = chatStore.get();
    if (selected) {
      loadChat(selected, {
        ...(chat.conversationId ? { conversationId: chat.conversationId } : {}),
      }).catch(() => undefined);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("zhizhang:sse-reconnect", onSseReconnect);
  }
  return () => {
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    if (typeof window !== "undefined") {
      window.removeEventListener("zhizhang:sse-reconnect", onSseReconnect);
    }
    stream.clear();
    unsubscribe();
  };
}
