import React, { useCallback, useEffect, useRef } from "react";
import { ChevronRight, Cpu, GitBranch, PenTool, Plus } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { IconButton, Select, Spinner } from "@zhizhang/ui/primitives";
import type { Target } from "../../../shared/views";
import { toolLabel } from "../../../context";
import { useChat } from "../../state/chatStore";
import {
  modelReady,
  newConversation,
  openConversation,
  openSettings,
  sendMessage,
  switchBranch,
} from "../../state/controller";
import { useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { AgentComposer } from "./AgentComposer";
import { AgentContextBar } from "./AgentContextBar";
import { AgentMessages } from "./AgentMessages";

/** V4.0 统一 Agent 指挥舱：展示 KV-Cache 命中率胶囊、树状分支切换、技能入口与实时子代理追踪。 */
export function AgentPanel({
  target,
  closeButton,
}: {
  target: Target;
  closeButton?: React.ReactNode;
}) {
  const messages = useChat((c) => c.messages);
  const streaming = useChat((c) =>
    Boolean(c.stream || c.thinkingStream || c.activeSubagents.length > 0),
  );
  const busy = useChat((c) => c.busy);
  const tool = useChat((c) => c.tool);
  const ended = useChat((c) => c.ended);
  const conversations = useChat((c) => c.conversations);
  const conversationId = useChat((c) => c.conversationId);
  const branches = useChat((c) => c.branches);
  const activeBranchId = useChat((c) => c.activeBranchId);
  const cache = useChat((c) => c.cacheTelemetry);
  const settings = useDesktop((s) => s.settings);
  const focus = useDesktop((s) => s.focus);
  const chapters = useDesktop((s) => s.chapters);
  const listRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const ready = modelReady(settings);
  const chatting = messages.length > 0 || streaming;

  const scrollBottomIfPinned = useCallback(() => {
    const box = listRef.current;
    if (!box || !pinnedRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, []);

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

  const send = useCallback(async (text: string, skillCommand?: string): Promise<boolean> => {
    try {
      pinnedRef.current = true;
      return await sendMessage(text, skillCommand);
    } catch (error) {
      notifyError(error);
      return false;
    }
  }, []);

  const handleAudit = useCallback(() => {
    const prompt =
      target.mode === "fanqie" ? C.agent.quickFanqie[1].text : C.agent.quickToutiao[2].text;
    const skill = target.mode === "fanqie" ? "review-chapter" : "tt-polish";
    void send(prompt, skill);
  }, [target.mode, send]);

  const where = [focus.workTitle, focus.title || focus.chapter || focus.article]
    .filter(Boolean)
    .join(" / ");
  const quick = target.mode === "fanqie" ? C.agent.quickFanqie : C.agent.quickToutiao;
  const branchValue = activeBranchId || branches.find((b) => b.active)?.id || "";

  return (
    <div className="zz-agent" data-testid="agent-panel">
      <header className="zz-agent__head">
        <div className="zz-agent__title-bar">
          <div className="zz-agent__heading-group">
            <strong className="zz-agent__heading">{C.dock.assistantHead}</strong>
            {cache.inputTokens > 0 ? (
              <span
                className="zz-cache-pill"
                data-testid="agent-cache-pill"
                title={C.agent.cacheTooltip(
                  cache.cachedTokens,
                  cache.inputTokens,
                  cache.cacheWriteTokens,
                )}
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
              disabled={busy}
              icon={<Plus size={14} />}
              onClick={() => run(newConversation)}
            />
            {closeButton}
          </div>
        </div>
        {conversations.length > 1 || branches.length > 1 ? (
          <div className="zz-agent__head-row">
            {conversations.length > 1 ? (
              <Select
                label={C.agent.conversations}
                testId="agent-conversations"
                className="zz-agent__conversations"
                value={conversationId}
                disabled={busy}
                options={conversations.map((c) => ({
                  value: c.id,
                  label: c.title || C.agent.untitled,
                }))}
                onChange={(id) => run(() => openConversation(id))}
              />
            ) : null}
            {branches.length > 1 ? (
              <div className="zz-branch-switch" data-testid="agent-branch-switch">
                <GitBranch size={12} aria-hidden="true" />
                <Select
                  label={C.agent.branchesLabel}
                  testId="agent-branches"
                  value={branchValue}
                  disabled={busy}
                  options={branches.map((b) => ({ value: b.id, label: b.label }))}
                  onChange={(branchId) => run(() => switchBranch(branchId))}
                />
              </div>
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
              <PenTool size={15} />
            </span>
            <h3>{C.agent.emptyTitle}</h3>
            <p>{C.agent.emptyHint}</p>
            <ul className="zz-suggest" aria-label={C.agent.suggest}>
              {quick.map((q) => (
                <li key={q.skill}>
                  <button
                    type="button"
                    className="zz-suggest__item"
                    data-testid={`agent-quick-${q.skill}`}
                    disabled={busy || !ready}
                    onClick={() => void send(q.text, q.skill)}
                  >
                    <span className="zz-suggest__text">
                      <strong>{q.label}</strong>
                      <span>{q.text}</span>
                    </span>
                    <ChevronRight size={14} aria-hidden="true" />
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
          {ended.reason === "cancelled" ? C.agent.stopped : (ended.message ?? C.agent.failed)}
        </p>
      ) : null}

      {!ready ? (
        <p className="zz-agent__status" role="status" data-tone="warn">
          {C.agent.noModel}{" "}
          <button type="button" className="zz-link" onClick={() => openSettings("models")}>
            {C.agent.openModels}
          </button>
        </p>
      ) : null}

      {chatting ? (
        <div className="zz-agent__quick">
          {quick.slice(0, 3).map((q) => (
            <button
              key={q.skill}
              type="button"
              className="zz-chip"
              data-testid={`agent-quick-${q.skill}`}
              disabled={busy || !ready}
              onClick={() => void send(q.text, q.skill)}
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
