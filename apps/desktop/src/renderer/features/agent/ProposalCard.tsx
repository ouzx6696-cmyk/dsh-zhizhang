import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  RotateCcw,
  X,
} from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import type { ActionProposal } from "../../../shared/types";
import type { Target } from "../../../shared/views";
import { useChat } from "../../state/chatStore";
import { askConfirm } from "../../state/confirm";
import { recordProposalDecision, navigate } from "../../state/controller";
import { scopeKey, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { applyProposal, readString } from "./proposal-apply";

type ProposalStatus = "pending" | "applied" | "dismissed";

const STORAGE_KEY = "zz.proposal.decisions.v1";
const MAX_STORED_DECISIONS = 2000;
export const DESTRUCTIVE_PROPOSALS = new Set<ActionProposal["kind"]>([
  "fanqie.chapter",
  "fanqie.chapter.merge",
  "fanqie.chapter.finalize",
  "toutiao.deliver",
]);

export function readLegacyProposalStatus(target: Target, id: string): ProposalStatus {
  const map = readDecisionMap();
  return map[decisionKey(target, id)] ?? "pending";
}

let cachedDecisionMap: Record<string, ProposalStatus> | null = null;
let cachedRawSource: string | null = null;

function readDecisionMap(): Record<string, ProposalStatus> {
  try {
    const raw =
      globalThis.localStorage?.getItem(STORAGE_KEY) ??
      globalThis.sessionStorage?.getItem(STORAGE_KEY) ??
      null;
    if (cachedDecisionMap && raw === cachedRawSource) return cachedDecisionMap;
    if (!raw) {
      cachedRawSource = raw;
      cachedDecisionMap = {};
      return cachedDecisionMap;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      cachedRawSource = raw;
      cachedDecisionMap = {};
      return cachedDecisionMap;
    }
    const out: Record<string, ProposalStatus> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === "applied" || v === "dismissed") out[k] = v;
    }
    cachedRawSource = raw;
    cachedDecisionMap = out;
    return out;
  } catch {
    cachedDecisionMap = {};
    return {};
  }
}

function decisionKey(target: Target, id: string): string {
  return `${scopeKey(target)}:${id}`;
}

export function writeLegacyProposalStatus(
  target: Target,
  id: string,
  status: ProposalStatus,
): void {
  try {
    const map = { ...readDecisionMap() };
    const key = decisionKey(target, id);
    delete map[key];
    if (status !== "pending") map[key] = status;
    const keys = Object.keys(map);
    if (keys.length > MAX_STORED_DECISIONS) {
      for (const drop of keys.slice(0, keys.length - MAX_STORED_DECISIONS)) delete map[drop];
    }
    const serialized = JSON.stringify(map);
    globalThis.localStorage?.setItem(STORAGE_KEY, serialized);
    cachedDecisionMap = map;
    cachedRawSource = serialized;
  } catch {
    // 忽略受限存储环境
  }
}

const MAX_PAYLOAD_STRING = 400;

function formatPayloadPreview(payload: Record<string, unknown>): string {
  return JSON.stringify(
    payload,
    (_key, value: unknown) => {
      if (typeof value === "string" && value.length > MAX_PAYLOAD_STRING) {
        return C.proposal.payloadTruncated(value.slice(0, MAX_PAYLOAD_STRING), value.length);
      }
      return value;
    },
    2,
  );
}

/** 对话内联提案确认卡：支持全 13 类结构化落盘提案，作者一键确认写入或取消并持久记录决定。 */
export function ProposalCard({ target, proposal }: { target: Target; proposal: ActionProposal }) {
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const sessionDecision = useChat((c): ProposalStatus | undefined =>
    Object.hasOwn(c.proposalDecisions, proposal.id) ? c.proposalDecisions[proposal.id] : undefined,
  );
  const [legacyStatus, setLegacyStatus] = useState<ProposalStatus>(() =>
    readLegacyProposalStatus(target, proposal.id),
  );
  const status: ProposalStatus = sessionDecision ?? legacyStatus;
  const [busy, setBusy] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const [jumpPending, setJumpPending] = useState(false);
  const payloadPreview = useMemo(
    () => (showPayload ? formatPayloadPreview(proposal.payload) : ""),
    [showPayload, proposal.payload],
  );

  const onConfirm = async () => {
    if (DESTRUCTIVE_PROPOSALS.has(proposal.kind)) {
      const ok = await askConfirm({
        message: C.proposal.destructiveConfirm(proposal.title),
        confirmLabel: C.proposal.confirm,
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const outcome = await applyProposal(target, proposal);
      writeLegacyProposalStatus(target, proposal.id, "applied");
      setLegacyStatus("applied");
      void recordProposalDecision(proposal.id, "applied");
      if (outcome?.jumpBiblePending) setJumpPending(true);
      notify({
        tone: outcome?.toastTone ?? "success",
        text: outcome?.toast ?? C.proposal.appliedToast,
      });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  const onDismiss = () => {
    writeLegacyProposalStatus(target, proposal.id, "dismissed");
    setLegacyStatus("dismissed");
    void recordProposalDecision(proposal.id, "dismissed");
  };

  const onReopen = () => {
    writeLegacyProposalStatus(target, proposal.id, "pending");
    setLegacyStatus("pending");
    void recordProposalDecision(proposal.id, "pending");
  };

  const openAfterApply = () => {
    if (proposal.kind === "fanqie.bible") {
      run(() => navigate({ kind: "bible", ...(jumpPending ? { tab: "pending" } : {}) }));
    } else if (
      proposal.kind === "fanqie.outline" ||
      proposal.kind === "fanqie.plan.promote" ||
      proposal.kind === "fanqie.chapter.merge" ||
      proposal.kind === "fanqie.work.settings"
    ) {
      run(() => navigate({ kind: "board" }));
    } else if (
      proposal.kind === "fanqie.chapter" ||
      proposal.kind === "fanqie.chapter.review" ||
      proposal.kind === "fanqie.chapter.finalize"
    ) {
      const chapter =
        readString(proposal.payload, "chapter") || readString(proposal.payload, "chapterId");
      run(() => navigate(chapter ? { kind: "writing", chapterId: chapter } : { kind: "writing" }));
    } else if (proposal.kind === "fanqie.library.bind" || proposal.kind === "fanqie.library.save") {
      run(() => navigate({ kind: "library" }));
    } else if (
      proposal.kind === "toutiao.source" ||
      proposal.kind === "toutiao.transition" ||
      proposal.kind === "toutiao.deliver"
    ) {
      run(() => navigate({ kind: "writing" }));
    }
  };

  const viewLinkLabel =
    proposal.kind === "fanqie.bible"
      ? jumpPending
        ? C.proposal.openBiblePending
        : C.proposal.openBible
      : proposal.kind === "fanqie.outline" ||
          proposal.kind === "fanqie.plan.promote" ||
          proposal.kind === "fanqie.chapter.merge" ||
          proposal.kind === "fanqie.work.settings"
        ? C.proposal.openBoard
        : proposal.kind === "fanqie.chapter" ||
            proposal.kind === "fanqie.chapter.review" ||
            proposal.kind === "fanqie.chapter.finalize"
          ? C.proposal.openChapter
          : proposal.kind === "fanqie.library.bind" || proposal.kind === "fanqie.library.save"
            ? C.proposal.openWarehouse
            : proposal.kind === "toutiao.source" ||
                proposal.kind === "toutiao.transition" ||
                proposal.kind === "toutiao.deliver"
              ? C.proposal.openDraft
              : "";

  return (
    <aside
      className="zz-proposal-card"
      data-testid="agent-proposal"
      data-proposal-id={proposal.id}
      data-kind={proposal.kind}
      data-status={status}
    >
      <header className="zz-proposal-card__head">
        <span className="zz-proposal-card__title">
          <FileCheck2 size={13} aria-hidden="true" />
          <strong>{proposal.title}</strong>
        </span>
        <span className="zz-proposal-card__badge">
          {status === "applied"
            ? C.proposal.applied
            : status === "dismissed"
              ? C.proposal.dismissed
              : C.proposal.badge}
        </span>
      </header>
      {proposal.summary ? <p className="zz-proposal-card__summary">{proposal.summary}</p> : null}
      {proposal.fields.length > 0 ? (
        <dl className="zz-proposal-card__fields">
          {proposal.fields.map((field, idx) => (
            <div key={`${field.label}-${idx}`} className="zz-proposal-card__row">
              <dt>{field.label}</dt>
              <dd>{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="zz-proposal-card__payload">
        <button
          type="button"
          className="zz-proposal-card__payload-toggle"
          data-testid="proposal-payload-toggle"
          aria-expanded={showPayload}
          onClick={() => setShowPayload((prev) => !prev)}
        >
          {showPayload ? (
            <ChevronDown size={12} aria-hidden="true" />
          ) : (
            <ChevronRight size={12} aria-hidden="true" />
          )}
          {showPayload ? C.proposal.hideRawPayload : C.proposal.showRawPayload}
        </button>
        {showPayload ? (
          <pre className="zz-proposal-card__payload-pre" data-testid="proposal-payload-preview">
            {payloadPreview}
          </pre>
        ) : null}
      </div>
      <footer className="zz-proposal-card__actions">
        {status === "pending" ? (
          <>
            <Button
              size="xs"
              variant="primary"
              data-testid="proposal-confirm"
              loading={busy}
              disabled={readonly || busy}
              onClick={() => void onConfirm()}
            >
              <Check size={12} aria-hidden="true" />
              {C.proposal.confirm}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              data-testid="proposal-dismiss"
              disabled={busy}
              onClick={onDismiss}
            >
              <X size={12} aria-hidden="true" />
              {C.proposal.dismiss}
            </Button>
          </>
        ) : status === "dismissed" ? (
          <Button size="xs" variant="ghost" onClick={onReopen}>
            <RotateCcw size={12} aria-hidden="true" />
            {C.proposal.reopen}
          </Button>
        ) : status === "applied" && viewLinkLabel ? (
          <button type="button" className="zz-cite-card__link" onClick={openAfterApply}>
            {viewLinkLabel}
            <ArrowRight size={12} aria-hidden="true" />
          </button>
        ) : null}
      </footer>
    </aside>
  );
}
