import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Inbox } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import type { TargetItem } from "../../../shared/views";
import { useChatShallow } from "../../state/chatStore";
import { navigate, openCompare } from "../../state/controller";
import { setDock } from "../../state/layout";
import { useDesktopShallow } from "../../state/store";
import { run } from "../../format";
import { readLegacyProposalStatus } from "../agent/ProposalCard";

function scrollToProposal(proposalId: string): void {
  const tryScroll = (attempts: number) => {
    const el = document.querySelector(`[data-proposal-id="${CSS.escape(proposalId)}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (attempts > 0) requestAnimationFrame(() => tryScroll(attempts - 1));
  };
  requestAnimationFrame(() => tryScroll(4));
}

/** 中栏顶条统一「待审」收件箱：聚合候选稿、未决提案卡与设定待确认，条目点击只负责跳转定位。 */
export function PendingInbox({ item }: { item: TargetItem }) {
  const { stagedChapters, chapters } = useDesktopShallow((s) => ({
    stagedChapters: s.stagedChapters,
    chapters: s.chapters,
  }));
  const { messages, proposalDecisions } = useChatShallow((c) => ({
    messages: c.messages,
    proposalDecisions: c.proposalDecisions,
  }));
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const candidates = useMemo(() => {
    if (item.target.mode !== "fanqie") return [];
    const titleById = new Map(chapters.map((c) => [c.id, c.title || c.id]));
    return Object.entries(stagedChapters).map(([chapterId, candidateId]) => ({
      chapterId,
      candidateId,
      title: titleById.get(chapterId) ?? chapterId,
    }));
  }, [item.target.mode, stagedChapters, chapters]);

  const proposals = useMemo(() => {
    return messages
      .flatMap((m) => m.proposals ?? [])
      .filter((p) => {
        const status = Object.hasOwn(proposalDecisions, p.id)
          ? proposalDecisions[p.id]
          : readLegacyProposalStatus(item.target, p.id);
        return status === "pending";
      });
  }, [messages, proposalDecisions, item.target]);

  const pendingBible = item.target.mode === "fanqie" ? (item.pendingBible ?? 0) : 0;
  const totalCount = candidates.length + proposals.length + pendingBible;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (totalCount === 0) return null;

  return (
    <div ref={rootRef} className="zz-menu-root zz-centerbar__menu">
      <Button
        size="xs"
        variant="ghost"
        data-testid="pending-inbox-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Inbox size={13} aria-hidden="true" />
        <span className="zz-centerbar__tool-label">{C.topbar.inbox.trigger}</span>
        <span className="zz-centerbar__badge" data-testid="pending-inbox-count">
          {totalCount}
        </span>
      </Button>
      {open ? (
        <div
          className="zz-inbox-popover"
          data-testid="pending-inbox"
          role="dialog"
          aria-label={C.topbar.inbox.label}
        >
          {candidates.length > 0 ? (
            <section className="zz-inbox-popover__group">
              <h3>{C.topbar.inbox.groupCandidates}</h3>
              <ul>
                {candidates.map((cand) => (
                  <li key={`${cand.chapterId}-${cand.candidateId}`}>
                    <button
                      type="button"
                      className="zz-inbox-popover__item"
                      data-testid={`inbox-candidate-${cand.chapterId}`}
                      onClick={() => {
                        setOpen(false);
                        void openCompare(cand.chapterId, cand.candidateId);
                      }}
                    >
                      <span className="zz-inbox-popover__title">{cand.title}</span>
                      <span className="zz-inbox-popover__cta">
                        {C.topbar.inbox.candidateAction}
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {proposals.length > 0 ? (
            <section className="zz-inbox-popover__group">
              <h3>{C.topbar.inbox.groupProposals}</h3>
              <ul>
                {proposals.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="zz-inbox-popover__item"
                      data-testid={`inbox-proposal-${p.id}`}
                      onClick={() => {
                        setOpen(false);
                        setDock(true);
                        scrollToProposal(p.id);
                      }}
                    >
                      <span className="zz-inbox-popover__title">{p.title}</span>
                      <span className="zz-inbox-popover__cta">
                        {C.topbar.inbox.proposalAction}
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {pendingBible > 0 ? (
            <section className="zz-inbox-popover__group">
              <h3>{C.topbar.inbox.groupBible}</h3>
              <ul>
                <li>
                  <button
                    type="button"
                    className="zz-inbox-popover__item"
                    data-testid="inbox-bible-pending"
                    onClick={() => {
                      setOpen(false);
                      void run(() => navigate({ kind: "bible", tab: "pending" }));
                    }}
                  >
                    <span className="zz-inbox-popover__title">
                      {C.topbar.inbox.bibleEntry(pendingBible)}
                    </span>
                    <span className="zz-inbox-popover__cta">
                      {C.topbar.inbox.bibleAction}
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </span>
                  </button>
                </li>
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
