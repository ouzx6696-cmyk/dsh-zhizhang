import React, { useEffect } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import { useChat } from "../../state/chatStore";
import { askConfirm } from "../../state/confirm";
import { compactConversation, handoffConversation, refreshUsage } from "../../state/controller";
import { run } from "../../format";

/** 右栏对话空间轨：展示对话容量占比与整理入口（75% 以上提示另开新对话）。 */
export function AgentContextBar() {
  const usage = useChat((c) => c.usage);
  const busy = useChat((c) => c.busy);
  const actionPending = useChat((c) => c.actionPending);
  const conversationId = useChat((c) => c.conversationId);
  const activeLeafId = useChat((c) => c.activeLeafId);

  useEffect(() => {
    if (!busy && conversationId) refreshUsage().catch(() => undefined);
  }, [busy, conversationId, activeLeafId]);

  if (!usage || usage.messages === 0) return null;

  const handleHandoff = async () => {
    if (busy || actionPending) return;
    if (!(await askConfirm(C.agent.handoffConfirm))) return;
    const ok = await handoffConversation();
    if (ok) notify({ tone: "success", text: C.agent.handoffDone });
  };

  return (
    <div
      className="zz-context"
      data-testid="agent-context"
      data-percent={usage.percent}
      data-level={usage.percent >= 60 ? "warn" : "normal"}
    >
      <div
        className="zz-context__rail"
        role="meter"
        aria-label={C.agent.context}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={usage.percent}
      >
        <span style={{ width: `${Math.min(100, usage.percent)}%` }} />
      </div>
      <span className="zz-context__label">{C.agent.contextUsage(usage.percent)}</span>
      <Button
        size="sm"
        variant="ghost"
        className="zz-context__compact"
        data-testid="agent-compact"
        disabled={busy || actionPending !== null || usage.messages === 0}
        onClick={() => run(compactConversation)}
      >
        {C.agent.compact}
      </Button>
      {usage.percent >= 75 ? (
        <Button
          size="sm"
          variant="ghost"
          className="zz-context__compact"
          data-testid="agent-context-handoff"
          disabled={busy || actionPending !== null}
          onClick={() => run(handleHandoff)}
        >
          {C.agent.handoffConversation}
        </Button>
      ) : null}
    </div>
  );
}
