import React, { useState } from "react";
import { ArrowRight, Check, FileCheck2, X } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import type { BibleOp, Provenance } from "@zhizhang/fanqie/bible";
import type { ActionProposal } from "../../../shared/types";
import type { Target } from "../../../shared/views";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError } from "../../format";

type ProposalStatus = "pending" | "applied" | "dismissed";

const STORAGE_PREFIX = "zz.proposal.state.";

function readStatus(id: string): ProposalStatus {
  try {
    const val = globalThis.sessionStorage?.getItem(STORAGE_PREFIX + id);
    if (val === "applied" || val === "dismissed") return val;
  } catch {
    // 忽略受限存储环境
  }
  return "pending";
}

function writeStatus(id: string, status: ProposalStatus): void {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_PREFIX + id, status);
  } catch {
    // 忽略受限存储环境
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const BIBLE_OP_TYPES = new Set([
  "entity.upsert",
  "state.add",
  "thread.upsert",
  "knowledge.set",
  "chapter.record",
  "rollup.upsert",
]);

function isBibleOp(value: unknown): value is BibleOp {
  if (!isRecord(value)) return false;
  return typeof value.type === "string" && BIBLE_OP_TYPES.has(value.type);
}

function isProvenance(value: unknown): value is Provenance {
  if (!isRecord(value)) return false;
  return (
    (value.source === "plan" || value.source === "ledger" || value.source === "author") &&
    typeof value.at === "string" &&
    value.at.length > 0
  );
}

function readString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === "string" ? val : "";
}

function readNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

async function applyProposal(target: Target, proposal: ActionProposal): Promise<void> {
  const payload = proposal.payload;
  if (proposal.kind === "fanqie.bible") {
    const ops: BibleOp[] = Array.isArray(payload.ops) ? payload.ops.filter(isBibleOp) : [];
    const from: Provenance = isProvenance(payload.from)
      ? payload.from
      : { source: "author", at: new Date().toISOString() };
    const proposed = await desktop.workbench("fanqie.bible.propose", {
      work: target.path,
      ops,
      from,
    });
    if (proposed.items.length > 0) {
      await desktop.workbench("fanqie.bible.decideMany", {
        work: target.path,
        ids: proposed.items.map((item) => item.id),
        decision: "accept",
      });
    }
    return;
  }

  if (proposal.kind === "fanqie.outline") {
    const raw = isRecord(payload.outline) ? payload.outline : {};
    const position = readNumber(raw, "position");
    const title = readString(raw, "title");
    const synopsis = readString(raw, "synopsis");
    const conflict = readString(raw, "conflict");
    const hook = readString(raw, "hook");
    if (!position || !title) return;
    const currentPlan = await desktop.workbench("fanqie.plan.get", { work: target.path });
    const nextItem = {
      position,
      ...(readNumber(raw, "volume") !== undefined ? { volume: readNumber(raw, "volume") } : {}),
      ...(readString(raw, "actId") ? { actId: readString(raw, "actId") } : {}),
      title,
      synopsis,
      conflict,
      hook,
      ...(readString(raw, "emotionBeat") ? { emotionBeat: readString(raw, "emotionBeat") } : {}),
    };
    const merged = [...currentPlan.outlines.filter((o) => o.position !== position), nextItem].sort(
      (a, b) => a.position - b.position,
    );
    await desktop.workbench("fanqie.plan.save", {
      work: target.path,
      outlines: merged,
    });
    return;
  }

  if (proposal.kind === "fanqie.chapter") {
    const chapter = readString(payload, "chapter");
    const title = readString(payload, "title");
    if (!chapter) return;
    await desktop.workbench("fanqie.chapter.save", {
      work: target.path,
      chapter,
      base: "",
      body: "",
      title: title || undefined,
    });
    desktopStore.set({ view: "writing", jumpChapterId: chapter });
    return;
  }

  if (proposal.kind === "fanqie.work.settings") {
    const gradeRaw = readString(payload, "grade");
    const scaleRaw = readString(payload, "scale");
    const tagsRaw = Array.isArray(payload.tags)
      ? payload.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : undefined;
    await desktop.workbench("fanqie.work.settings", {
      work: target.path,
      ...(readNumber(payload, "targetWords") !== undefined
        ? { targetWords: readNumber(payload, "targetWords") }
        : {}),
      ...(readNumber(payload, "dailyTargetChars") !== undefined
        ? { dailyTargetChars: readNumber(payload, "dailyTargetChars") }
        : {}),
      ...(readNumber(payload, "targetTotalWords") !== undefined
        ? { targetTotalWords: readNumber(payload, "targetTotalWords") }
        : {}),
      ...(gradeRaw === "economy" || gradeRaw === "standard" || gradeRaw === "premium"
        ? { grade: gradeRaw }
        : {}),
      ...(scaleRaw === "short" || scaleRaw === "medium" || scaleRaw === "long"
        ? { scale: scaleRaw }
        : {}),
      ...(typeof payload.synopsis === "string" ? { synopsis: payload.synopsis } : {}),
      ...(tagsRaw ? { tags: tagsRaw } : {}),
    });
    return;
  }

  if (proposal.kind === "toutiao.source") {
    const sourceId = readString(payload, "sourceId");
    const content = readString(payload, "content");
    const kindRaw = readString(payload, "kind");
    const kind = kindRaw === "file" || kindRaw === "classic" ? kindRaw : "paste";
    if (!sourceId || !content) return;
    await desktop.workbench("toutiao.source.register", {
      articleDir: target.path,
      sourceId,
      kind,
      content,
    });
  }
}

/** 对话内联提案确认卡：展示 Agent 整理好的结构化表单内容，作者一键确认写入或取消。 */
export function ProposalCard({ target, proposal }: { target: Target; proposal: ActionProposal }) {
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const [status, setStatus] = useState<ProposalStatus>(() => readStatus(proposal.id));
  const [busy, setBusy] = useState(false);

  const onConfirm = async () => {
    setBusy(true);
    try {
      await applyProposal(target, proposal);
      writeStatus(proposal.id, "applied");
      setStatus("applied");
      notify({ tone: "success", text: C.proposal.appliedToast });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  const onDismiss = () => {
    writeStatus(proposal.id, "dismissed");
    setStatus("dismissed");
  };

  const openAfterApply = () => {
    if (proposal.kind === "fanqie.bible") {
      desktopStore.set({ view: "bible" });
    } else if (proposal.kind === "fanqie.outline") {
      desktopStore.set({ view: "board" });
    } else if (proposal.kind === "fanqie.chapter") {
      const chapter = readString(proposal.payload, "chapter");
      desktopStore.set({ view: "writing", ...(chapter ? { jumpChapterId: chapter } : {}) });
    }
  };

  const viewLinkLabel =
    proposal.kind === "fanqie.bible"
      ? C.proposal.openBible
      : proposal.kind === "fanqie.outline"
        ? C.proposal.openBoard
        : proposal.kind === "fanqie.chapter"
          ? C.proposal.openChapter
          : "";

  return (
    <aside
      className="zz-proposal-card"
      data-testid="agent-proposal"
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
