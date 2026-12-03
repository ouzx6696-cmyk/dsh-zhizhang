import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, PenTool, Plus } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, IconButton, Select, Spinner } from "@zhizhang/ui/primitives";
import { readPref, writePref, PREF } from "@zhizhang/workbench/client";
import type { SessionIntent, Target } from "../../../shared/views";
import { toolLabel } from "../../../context";
import { useChat } from "../../state/chatStore";
import {
  modelReady,
  newConversation,
  openConversation,
  openPipeline,
  openSettings,
  sendMessage,
} from "../../state/controller";
import { sameTarget, scopeKey, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { AgentComposer } from "./AgentComposer";
import { AgentContextBar } from "./AgentContextBar";
import { AgentMessages } from "./AgentMessages";

interface QuickAction {
  id: string;
  label: string;
  text: string;
  intent: SessionIntent;
}

function quickActions(mode: Target["mode"]): QuickAction[] {
  return mode === "fanqie"
    ? [
        {
          id: "continue",
          label: C.agent.quick.continue,
          text: C.agent.quick.continueText,
          intent: "continue",
        },
        {
          id: "bible",
          label: C.proposal.quickAddBible,
          text: C.proposal.quickAddBibleText,
          intent: "chat",
        },
        {
          id: "diagnose",
          label: C.cowriter.quickDiagnose,
          text: C.cowriter.quickDiagnoseText,
          intent: "diagnose",
        },
      ]
    : [
        {
          id: "continue",
          label: C.agent.quick.continue,
          text: C.agent.quick.continueText,
          intent: "continue",
        },
        {
          id: "source",
          label: C.proposal.quickAddSource,
          text: C.proposal.quickAddSourceText,
          intent: "chat",
        },
        {
          id: "diagnose",
          label: C.cowriter.quickDiagnose,
          text: C.cowriter.quickDiagnoseText,
          intent: "diagnose",
        },
      ];
}

/** 输入草稿按作用目标暂存，切换作品后回来不丢。 */
function useDraft(scope: string): [string, (value: string) => void] {
  const key = PREF.agentDraft + scope;
  const [draft, setDraft] = useState(() => readPref(key));
  useEffect(() => setDraft(readPref(key)), [key]);
  return [
    draft,
    (value: string) => {
      setDraft(value);
      writePref(key, value);
    },
  ];
}

/** 柔和纸面 C2 右栏“只读助手”卡：只查阅，不改正文；支持原文引用卡与快速发起连续性复查。 */
export function AgentPanel({ target }: { target: Target }) {
  const messages = useChat((c) => c.messages);
  const streaming = useChat((c) => Boolean(c.stream || c.thinkingStream));
  const busy = useChat((c) => c.busy);
  const tool = useChat((c) => c.tool);
  const ended = useChat((c) => c.ended);
  const conversations = useChat((c) => c.conversations);
  const conversationId = useChat((c) => c.conversationId);
  const settings = useDesktop((s) => s.settings);
  const focus = useDesktop((s) => s.focus);
  const chapters = useDesktop((s) => s.chapters);
  const runs = useDesktop((s) => s.runs);
  const [draft, setDraft] = useDraft(scopeKey(target));
  const list = useRef<HTMLDivElement>(null);
  const ready = modelReady(settings);

  const chatting = messages.length > 0 || streaming;

  useEffect(() => {
    const box = list.current;
    if (!box) return;
    box.scrollTop = chatting ? box.scrollHeight : 0;
  }, [chatting, messages, streaming]);

  const send = async (text: string, intent?: SessionIntent) => {
    try {
      if ((await sendMessage(text, intent)) && !intent) setDraft("");
    } catch (error) {
      notifyError(error);
    }
  };

  const activeRun = runs.find((r) => sameTarget(r.target, target));
  const where = [focus.workTitle, focus.title || focus.chapter || focus.article]
    .filter(Boolean)
    .join(" / ");
  const quick = quickActions(target.mode);
  const submit = () => {
    if (!busy && ready && draft.trim()) void send(draft);
  };

  return (
    <div className="zz-agent" data-testid="agent-panel">
      <header className="zz-agent__head">
        <div className="zz-agent__title-bar">
          <strong className="zz-agent__heading">{C.dock.assistantHead}</strong>
          <IconButton
            label={C.agent.newConversation}
            size="xs"
            variant="ghost"
            data-testid="agent-new-conversation"
            disabled={busy}
            icon={<Plus size={14} />}
            onClick={() => run(newConversation)}
          />
        </div>
        {conversations.length > 1 ? (
          <div className="zz-agent__head-row">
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
          </div>
        ) : null}
        <AgentContextBar />
        {activeRun ? (
          <div className="zz-live-strip" data-testid="agent-live-run" data-state={activeRun.state}>
            <span>
              <strong>{C.cowriter.livePipeline}</strong> ·{" "}
              {C.workflow.kind[activeRun.kind] ?? activeRun.kind}
              {activeRun.stages.length ? ` (${activeRun.stages.length})` : ""}
            </span>
            <Button size="xs" variant="ghost" onClick={() => openPipeline()}>
              {C.cowriter.openPipelineDetail}
            </Button>
          </div>
        ) : null}
      </header>
      <div className="zz-agent__list" ref={list}>
        {chatting ? (
          <AgentMessages
            target={target}
            messages={messages}
            onContinuityAudit={
              ready && !busy ? () => void send(C.cowriter.quickDiagnoseText, "diagnose") : undefined
            }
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
                <li key={q.id}>
                  <button
                    type="button"
                    className="zz-suggest__item"
                    data-testid={`agent-quick-${q.id}`}
                    disabled={busy || !ready}
                    onClick={() => void send(q.text, q.intent)}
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
          {quick.map((q) => (
            <button
              key={q.id}
              type="button"
              className="zz-chip"
              data-testid={`agent-quick-${q.id}`}
              disabled={busy || !ready}
              onClick={() => void send(q.text, q.intent)}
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
        draft={draft}
        busy={busy}
        ready={ready}
        where={where}
        onDraftChange={setDraft}
        onSubmit={submit}
      />
    </div>
  );
}
