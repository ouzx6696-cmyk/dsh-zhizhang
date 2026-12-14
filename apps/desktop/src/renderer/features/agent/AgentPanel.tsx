import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Cpu,
  MoreHorizontal,
  PenTool,
  Map as MapIcon,
  BookCheck,
  Plus,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, IconButton, Menu, Select, Spinner, type MenuItem } from "@zhizhang/ui/primitives";
import { bindingFor } from "../../../shared/roles";
import type { CognitivePhaseId, Target } from "../../../shared/views";
import { toolLabel } from "../../../context";
import { useChatShallow } from "../../state/chatStore";
import { askConfirm } from "../../state/confirm";
import {
  handoffConversation,
  manageConversation,
  modelReady,
  newConversation,
  openConversation,
  openSettings,
  sendMessage,
  setCognitivePhase,
  switchBranch,
} from "../../state/controller";
import { useDesktopShallow } from "../../state/store";
import { notifyError, run } from "../../format";
import { AgentComposer } from "./AgentComposer";
import { AgentContextBar } from "./AgentContextBar";
import { AgentMessages } from "./AgentMessages";

type FanqiePhaseKey = "plan" | "write" | "edit";

const FANQIE_PHASE_ORDER: readonly FanqiePhaseKey[] = ["plan", "write", "edit"];

function normalizeFanqiePhase(phase: CognitivePhaseId | null): FanqiePhaseKey {
  if (phase === "plan" || phase === "write" || phase === "edit") return phase;
  return "write";
}

/** 统一创作搭档栏：对话流、技能与上下文状态（遥测默认隐藏，分支与会话管理收进更多菜单）。 */
export function AgentPanel({
  target,
  closeButton,
}: {
  target: Target;
  closeButton?: React.ReactNode;
}) {
  const {
    messages,
    streaming,
    busy,
    tool,
    ended,
    conversations,
    conversationId,
    branches,
    activeBranchId,
    cache,
    actionPending,
    cognitivePhase,
    revisionRound,
    maxRevisionRounds,
    revisionCapReached,
  } = useChatShallow((c) => ({
    messages: c.messages,
    streaming: Boolean(c.stream || c.thinkingStream || c.activeSubagents.length > 0),
    busy: c.busy,
    tool: c.tool,
    ended: c.ended,
    conversations: c.conversations,
    conversationId: c.conversationId,
    branches: c.branches,
    activeBranchId: c.activeBranchId,
    cache: c.cacheTelemetry,
    actionPending: c.actionPending,
    cognitivePhase: c.cognitivePhase,
    revisionRound: c.revisionRound,
    maxRevisionRounds: c.maxRevisionRounds,
    revisionCapReached: c.revisionCapReached,
  }));
  const { settings, readonly, focus, chapters, chapterTrack1 } = useDesktopShallow((s) => ({
    settings: s.settings,
    readonly: Boolean(s.workspace?.readonly),
    focus: s.focus,
    chapters: s.chapters,
    chapterTrack1: s.chapterTrack1,
  }));
  const [moreOpen, setMoreOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const lastSentRef = useRef<{ text: string; skillCommand?: string } | null>(null);
  const ready = modelReady(settings);
  const chatting = messages.length > 0 || streaming;

  const scrollRafRef = useRef(0);
  const scrollBottomIfPinned = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const box = listRef.current;
      if (!box || !pinnedRef.current) return;
      box.scrollTop = box.scrollHeight;
    });
  }, []);

  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  useEffect(() => {
    const box = listRef.current;
    if (!box) return;
    if (!chatting) {
      box.scrollTop = 0;
      pinnedRef.current = true;
      return;
    }
    scrollBottomIfPinned();
  }, [chatting, messages.length, streaming, scrollBottomIfPinned]);

  useEffect(() => {
    const box = listRef.current;
    if (!box || !chatting || typeof ResizeObserver === "undefined") return;
    const inner = box.firstElementChild;
    if (!inner) return;
    const ro = new ResizeObserver(() => scrollBottomIfPinned());
    ro.observe(inner);
    return () => ro.disconnect();
  }, [chatting, scrollBottomIfPinned]);

  const send = useCallback(
    async (
      text: string,
      skillCommand?: string,
      phaseOverride?: CognitivePhaseId,
    ): Promise<boolean> => {
      try {
        pinnedRef.current = true;
        lastSentRef.current = { text, skillCommand };
        return await sendMessage(text, skillCommand, phaseOverride);
      } catch (error) {
        notifyError(error);
        return false;
      }
    },
    [],
  );

  const handleAudit = useCallback(() => {
    const prompt =
      target.mode === "fanqie" ? C.agent.quickByPhase.edit[1].text : C.agent.quickToutiao[2].text;
    const skill = target.mode === "fanqie" ? "review" : "tt-polish";
    void send(prompt, skill, target.mode === "fanqie" ? "edit" : undefined);
  }, [target.mode, send]);

  const handleHandoff = useCallback(async () => {
    if (busy || actionPending) return;
    if (!(await askConfirm(C.agent.handoffConfirm))) return;
    const ok = await handoffConversation();
    if (ok) notify({ tone: "success", text: C.agent.handoffDone });
  }, [busy, actionPending]);

  const handleDeleteCurrent = useCallback(async () => {
    if (busy || readonly || !conversationId) return;
    if (!(await askConfirm({ message: C.agent.deleteSessionConfirm, danger: true }))) return;
    await manageConversation({ action: "delete", conversationId });
  }, [busy, readonly, conversationId]);

  const activeModel = settings ? bindingFor(settings.models.roles, "primary")?.model : "";
  const showTelemetry = Boolean(settings?.writer?.showTelemetry);
  const lastUserMessage =
    ended && ended.reason !== "done" && ended.reason !== "cancelled"
      ? messages.findLast((m) => m.role === "user")
      : undefined;

  const isFanqie = target.mode === "fanqie";
  const activePhase = normalizeFanqiePhase(cognitivePhase);
  const where = [focus.workTitle, focus.title || focus.chapter || focus.article]
    .filter(Boolean)
    .join(" / ");
  const quick: ReadonlyArray<{ id: string; label: string; skill: string; text: string }> = isFanqie
    ? C.agent.quickByPhase[activePhase]
    : C.agent.quickToutiao.map((q) => ({ id: q.skill, ...q }));
  const track1Handoff =
    isFanqie &&
    activePhase !== "edit" &&
    chapterTrack1 &&
    chapterTrack1.count > 0 &&
    (!focus.chapter || chapterTrack1.chapterId === focus.chapter)
      ? chapterTrack1
      : null;
  const branchValue = activeBranchId || branches.find((b) => b.active)?.id || "";
  const visibleConversations = useMemo(
    () => conversations.filter((c) => !c.archived || c.id === conversationId),
    [conversations, conversationId],
  );
  const moreItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [];
    if (branches.length > 1) {
      items.push({ id: "h-branches", label: C.agent.branchesLabel, heading: true });
      for (const b of branches) {
        items.push({
          id: `branch-${b.id}`,
          label: b.id === branchValue ? `${b.label} ✓` : b.label,
          disabled: busy,
          onSelect: () => void run(() => switchBranch(b.id)),
        });
      }
      if (messages.length > 0 || (visibleConversations.length > 1 && conversationId && !readonly)) {
        items.push({ id: "sep-branches", label: "", separator: true });
      }
    }
    if (messages.length > 0) {
      items.push({
        id: "handoff",
        label: C.agent.handoffConversation,
        disabled: busy || actionPending !== null,
        onSelect: () => void run(handleHandoff),
      });
    }
    if (visibleConversations.length > 1 && conversationId && !readonly) {
      items.push({
        id: "delete",
        label: C.agent.deleteSession,
        danger: true,
        disabled: busy,
        onSelect: () => void run(handleDeleteCurrent),
      });
    }
    return items;
  }, [
    branches,
    branchValue,
    busy,
    messages.length,
    visibleConversations.length,
    conversationId,
    readonly,
    actionPending,
    handleHandoff,
    handleDeleteCurrent,
  ]);

  return (
    <div className="zz-agent" data-testid="agent-panel">
      <header className="zz-agent__head">
        <div className="zz-agent__title-bar">
          <div className="zz-agent__heading-group">
            <strong className="zz-agent__heading">{C.dock.assistantHead}</strong>
            {showTelemetry && activeModel ? (
              <span className="zz-meta-tag" title={activeModel}>
                {activeModel}
              </span>
            ) : null}
            {showTelemetry && cache.inputTokens > 0 ? (
              <span
                className="zz-cache-pill"
                data-testid="agent-cache-pill"
                title={[
                  activeModel ? `${C.agent.telemetryInfo}: ${activeModel}` : "",
                  C.agent.cacheTooltip(
                    cache.cachedTokens,
                    cache.inputTokens,
                    cache.cacheWriteTokens,
                  ),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <Cpu size={11} aria-hidden="true" />
                {C.agent.cachePill(cache.hitRate)}
              </span>
            ) : null}
          </div>
          <div className="zz-agent__head-actions">
            <IconButton
              label={C.agent.newConversation}
              size="xs"
              variant="ghost"
              data-testid="agent-new-conversation"
              icon={<Plus size={14} />}
              onClick={() => run(() => newConversation())}
            />
            {moreItems.length > 0 ? (
              <div className="zz-menu-root zz-agent__more-menu">
                <IconButton
                  label={C.agent.moreActions}
                  size="xs"
                  variant="ghost"
                  data-testid="agent-more-actions"
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  icon={<MoreHorizontal size={14} />}
                  onClick={() => setMoreOpen((v) => !v)}
                />
                {moreOpen ? (
                  <Menu
                    label={C.agent.moreActions}
                    className="zz-menu--end"
                    items={moreItems}
                    onClose={() => setMoreOpen(false)}
                  />
                ) : null}
              </div>
            ) : null}
            {closeButton}
          </div>
        </div>
        {visibleConversations.length > 1 ? (
          <div className="zz-agent__head-row">
            <Select
              label={C.agent.conversations}
              testId="agent-conversations"
              className="zz-agent__conversations"
              value={conversationId}
              options={visibleConversations.map((c) => {
                const tag = C.agent.sessionKindTag(c.kind);
                const base = c.title || C.agent.untitled;
                const prefixed = tag ? `[${tag}] ${base}` : base;
                return {
                  value: c.id,
                  label: c.busy ? `${prefixed}${C.agent.sessionBusySuffix}` : prefixed,
                };
              })}
              onChange={(id) => run(() => openConversation(id))}
            />
          </div>
        ) : null}
        {isFanqie ? (
          <div className="zz-phase-strip" data-testid="agent-phase-strip">
            <div
              className="zz-phase-strip__seg"
              role="tablist"
              aria-label={C.agent.phaseStripLabel}
            >
              {FANQIE_PHASE_ORDER.map((phase) => (
                <button
                  key={phase}
                  type="button"
                  role="tab"
                  className="zz-phase-strip__btn"
                  data-phase={phase}
                  data-testid={`agent-phase-${phase}`}
                  aria-selected={activePhase === phase}
                  title={C.agent.phaseHint(phase)}
                  disabled={busy}
                  onClick={() => setCognitivePhase(phase)}
                >
                  {C.agent.phaseLabel(phase)}
                </button>
              ))}
            </div>
            {activePhase === "edit" && revisionRound > 0 ? (
              <span
                className="zz-phase-strip__cap zz-tabular"
                data-testid="agent-revision-cap"
                data-cap={revisionCapReached ? "reached" : "open"}
                title={C.agent.revisionCapNotice(revisionRound, maxRevisionRounds)}
              >
                {C.agent.revisionCapPill(revisionRound, maxRevisionRounds)}
              </span>
            ) : null}
          </div>
        ) : null}
        <AgentContextBar />
      </header>

      <div
        className="zz-agent__list"
        ref={listRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
        }}
      >
        {chatting ? (
          <AgentMessages
            target={target}
            messages={messages}
            busy={busy}
            onContinuityAudit={ready && !busy ? handleAudit : undefined}
          />
        ) : (
          <section className="zz-agent__welcome" data-testid="agent-welcome">
            <span className="zz-agent__welcome-icon" aria-hidden="true">
              {isFanqie && activePhase === "plan" ? (
                <MapIcon size={18} />
              ) : isFanqie && activePhase === "edit" ? (
                <BookCheck size={18} />
              ) : (
                <PenTool size={18} />
              )}
            </span>
            <h3>{isFanqie ? C.agent.starter[activePhase] : C.agent.emptyTitle}</h3>
            <p>{ready ? C.agent.emptyHint : C.agent.offlineHint}</p>
            <ul className="zz-suggest" aria-label={C.agent.suggest}>
              {quick.map((q) => (
                <li key={q.id}>
                  <button
                    type="button"
                    className="zz-suggest__item"
                    data-testid={`agent-quick-${q.id}`}
                    disabled={busy || !ready}
                    title={q.text}
                    onClick={() => void send(q.text, q.skill, isFanqie ? activePhase : undefined)}
                  >
                    <span className="zz-suggest__lead">
                      <Sparkles size={13} className="zz-suggest__icon" aria-hidden="true" />
                      <strong>{q.label}</strong>
                    </span>
                    <code className="zz-suggest__cmd">/{q.skill}</code>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {busy ? (
        <p className="zz-agent__status" role="status" data-testid="agent-busy">
          <Spinner size="sm" label={C.agent.thinking} />
          {tool ? C.agent.usingTool(toolLabel(tool)) : C.agent.thinking}
        </p>
      ) : ended && ended.reason !== "done" ? (
        <p
          className="zz-agent__status"
          role="status"
          data-testid="agent-ended"
          data-reason={ended.reason}
          data-tone={ended.reason === "cancelled" ? "neutral" : "bad"}
        >
          <span>
            {ended.reason === "cancelled" ? C.agent.stopped : (ended.message ?? C.agent.failed)}
          </span>
          {ended.reason !== "cancelled" && lastUserMessage && ready ? (
            <button
              type="button"
              className="zz-link"
              data-testid="agent-retry-last"
              onClick={() => {
                const retryText = lastSentRef.current?.text || lastUserMessage.text;
                const retrySkill =
                  lastSentRef.current?.skillCommand ||
                  /^\/([\w-]+)/.exec(retryText.trimStart())?.[1];
                void send(retryText, retrySkill);
              }}
            >
              <RotateCcw size={12} aria-hidden="true" /> {C.agent.retryLast}
            </button>
          ) : null}
          {ended.reason !== "cancelled" ? (
            <button type="button" className="zz-link" onClick={() => openSettings("models")}>
              {C.agent.checkModels}
            </button>
          ) : null}
        </p>
      ) : null}

      {!ready ? (
        <div className="zz-agent__connect-card" role="status" data-testid="agent-no-model">
          <span>{C.agent.noModel}</span>
          <Button size="xs" variant="primary" onClick={() => openSettings("models")}>
            {C.agent.openModels}
          </Button>
        </div>
      ) : null}

      {track1Handoff && ready && !busy ? (
        <div className="zz-agent__handoff" data-testid="agent-track1-handoff" role="status">
          <span className="zz-agent__handoff-text">
            <AlertTriangle size={12} aria-hidden="true" />
            {C.agent.handoffTrack1(track1Handoff.count)}
          </span>
          <Button
            size="xs"
            variant="soft"
            data-testid="agent-track1-handoff-btn"
            onClick={() => {
              setCognitivePhase("edit");
              void send(C.agent.handoffTrack1Prompt(track1Handoff.codes), "revise", "edit");
            }}
          >
            {C.agent.handoffTrack1Action}
          </Button>
        </div>
      ) : null}

      {chatting ? (
        <div className="zz-agent__quick">
          {quick.slice(0, 3).map((q) => (
            <button
              key={q.id}
              type="button"
              className="zz-chip"
              data-testid={`agent-quick-${q.id}`}
              disabled={busy || !ready}
              onClick={() => void send(q.text, q.skill, isFanqie ? activePhase : undefined)}
            >
              {q.label}
            </button>
          ))}
        </div>
      ) : null}

      <AgentComposer
        target={target}
        focus={focus}
        chapters={chapters}
        busy={busy}
        ready={ready}
        where={where}
        onSend={send}
      />
    </div>
  );
}
