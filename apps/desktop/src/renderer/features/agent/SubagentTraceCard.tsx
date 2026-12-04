import React from "react";
import { Bot, CheckCircle2, GitBranch, Loader2, XCircle } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import type { SubagentTraceView } from "../../../shared/types";
import { openCompare } from "../../state/controller";
import { useDesktop } from "../../state/store";

/** 专家子代理委派折叠卡：展示子代理角色、运行态、缓存命中率以及并行 Fan-Out 多路线进度。 */
export function SubagentTraceCard({
  trace,
  live = false,
}: {
  trace: SubagentTraceView;
  live?: boolean;
}) {
  const focusChapter = useDesktop((s) => s.focus.chapter ?? "");
  const stagedChapters = useDesktop((s) => s.stagedChapters);
  const roleLabel = C.agent.subagentKinds[trace.kind];
  const statusLabel = C.agent.subagentStatus[trace.status];

  const resolveBranchChapter = (branch: {
    candidateId?: string;
    label: string;
    summary?: string;
  }): string => {
    if (branch.candidateId) {
      for (const [chapterId, cid] of Object.entries(stagedChapters)) {
        if (cid === branch.candidateId) return chapterId;
      }
    }
    const text = `${branch.label} ${branch.summary ?? ""} ${trace.title ?? ""}`;
    const matched = /\b(ch-\d+)\b/i.exec(text);
    return matched ? matched[1].toLowerCase() : focusChapter;
  };

  return (
    <details
      className="zz-subagent-card"
      open={live || trace.status === "running"}
      data-testid="agent-subagent"
      data-kind={trace.kind}
      data-status={trace.status}
    >
      <summary className="zz-subagent-card__head">
        <span className="zz-subagent-card__title">
          {trace.status === "running" ? (
            <Loader2 size={13} className="zz-spin" aria-hidden="true" />
          ) : trace.status === "done" ? (
            <CheckCircle2 size={13} aria-hidden="true" />
          ) : trace.status === "failed" ? (
            <XCircle size={13} aria-hidden="true" />
          ) : (
            <Bot size={13} aria-hidden="true" />
          )}
          <strong>{trace.title || roleLabel}</strong>
        </span>
        <span className="zz-subagent-card__meta">
          <span className="zz-subagent-card__status">{statusLabel}</span>
        </span>
      </summary>
      <div className="zz-subagent-card__body">
        {trace.branches && trace.branches.length > 0 ? (
          <ul className="zz-subagent-branches">
            {trace.branches.map((branch, idx) => (
              <li key={`${branch.label}-${idx}`} data-status={branch.status}>
                <span className="zz-subagent-branches__label">
                  <GitBranch size={11} aria-hidden="true" />
                  <strong>{branch.label}</strong>
                </span>
                {branch.summary ? <span className="zz-muted">{branch.summary}</span> : null}
                {branch.candidateId && resolveBranchChapter(branch) ? (
                  <button
                    type="button"
                    className="zz-link"
                    onClick={() =>
                      void openCompare(resolveBranchChapter(branch), branch.candidateId)
                    }
                  >
                    {C.agent.artifactOpenCompare}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {trace.stream && trace.status === "running" ? (
          <p className="zz-subagent-card__stream">{trace.stream}</p>
        ) : trace.summary ? (
          <p className="zz-subagent-card__summary">{trace.summary}</p>
        ) : null}
      </div>
    </details>
  );
}
