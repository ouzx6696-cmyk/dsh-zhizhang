import React, { useState } from "react";
import { CheckCheck } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import type { ActionProposal } from "../../../shared/types";
import type { Target } from "../../../shared/views";
import { useChat } from "../../state/chatStore";
import { recordProposalDecision } from "../../state/controller";
import { useDesktop } from "../../state/store";
import { applyProposal } from "./proposal-apply";
import { DESTRUCTIVE_PROPOSALS } from "./ProposalCard";

export function ProposalBatchBar({
  target,
  proposals,
}: {
  target: Target;
  proposals: readonly ActionProposal[];
}) {
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const conversationId = useChat((c) => c.conversationId);
  const decisions = useChat((c) => c.proposalDecisions);
  const [busy, setBusy] = useState(false);

  const pending = proposals.filter((p) => {
    if (DESTRUCTIVE_PROPOSALS.has(p.kind)) return false;
    const st = Object.hasOwn(decisions, p.id) ? decisions[p.id] : "pending";
    return st === "pending";
  });
  if (pending.length < 2) return null;

  const confirmAll = async () => {
    if (readonly || busy) return;
    setBusy(true);
    let applied = 0;
    let skipped = 0;
    let hasWarning = false;
    try {
      for (const item of pending) {
        try {
          await recordProposalDecision(item.id, "applying", target, conversationId);
          const outcome = await applyProposal(target, item);
          if (outcome?.cancelled) {
            await recordProposalDecision(item.id, "pending", target, conversationId);
            skipped += 1;
            continue;
          }
          await recordProposalDecision(item.id, "applied", target, conversationId);
          applied += 1;
          if (outcome?.toastTone === "warning" || outcome?.jumpBiblePending) {
            hasWarning = true;
            if (outcome?.toast) notify({ tone: "warning", text: outcome.toast });
          }
        } catch {
          skipped += 1;
        }
      }
      notify({
        tone: skipped > 0 || hasWarning ? "warning" : "success",
        text: C.proposal.batchDone(applied, skipped),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zz-proposal-batch">
      <Button
        size="xs"
        variant="soft"
        data-testid="proposal-batch-confirm"
        loading={busy}
        disabled={readonly}
        onClick={() => void confirmAll()}
      >
        <CheckCheck size={12} aria-hidden="true" />
        {C.proposal.batchConfirm(pending.length)}
      </Button>
    </div>
  );
}
