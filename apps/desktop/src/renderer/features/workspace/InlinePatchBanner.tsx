import React, { useMemo, useState } from "react";
import { ArrowRight, Check, Sparkles, X } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, IconButton } from "@zhizhang/ui/primitives";
import type { Target } from "../../../shared/views";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { buildInlineDiff } from "../canvas/compare-diff";
import { applySuggestedPatch } from "./patch-apply";

const C = DESKTOP_COPY;

export interface InlinePatchBannerProps {
  target: Target;
  docId: string;
  docTitle: string;
  docBody: string;
  docRevision: string;
  docReady: boolean;
  editing: boolean;
  readonly: boolean;
  onJumpDoc?: (id: string) => void;
  onSaveDoc: (body: string, base: string) => Promise<void>;
}

/**
 * 助手行内局部改写建议浮条（番茄长篇 / 头条图文双模式通用）：
 * 展示精确红删/绿增对照与修改理由，仅在作者点击“采纳此建议”后落盘并记录 Undo 快照。
 */
export function InlinePatchBanner({
  target,
  docId,
  docTitle,
  docBody,
  docRevision,
  docReady,
  editing,
  readonly,
  onJumpDoc,
  onSaveDoc,
}: InlinePatchBannerProps) {
  const pendingPatch = useDesktop((s) => s.pendingPatch);
  const [busy, setBusy] = useState(false);

  const patchDocId =
    target.mode === "toutiao" ? (pendingPatch?.articleId ?? "") : (pendingPatch?.chapterId ?? "");
  const sameDoc = Boolean(pendingPatch && (!patchDocId || patchDocId === docId));
  const noChange = Boolean(pendingPatch && pendingPatch.quote === pendingPatch.replacement);
  const match = useMemo(() => {
    if (!pendingPatch || !sameDoc || !docReady) return null;
    return applySuggestedPatch(docBody, pendingPatch.quote, pendingPatch.replacement);
  }, [pendingPatch, sameDoc, docReady, docBody]);

  const segs = useMemo(() => {
    if (!pendingPatch) return [];
    return buildInlineDiff(pendingPatch.quote, pendingPatch.replacement);
  }, [pendingPatch]);

  if (!pendingPatch) return null;

  const dismiss = () => desktopStore.set({ pendingPatch: null });

  const acceptPatch = async () => {
    if (!match || !match.ok || noChange || editing || readonly) return;
    setBusy(true);
    try {
      desktopStore.set({
        adoptedUndo: {
          target,
          chapter: docId,
          title: docTitle,
          body: docBody,
        },
      });
      await onSaveDoc(match.nextBody, docRevision);
      desktopStore.set({ pendingPatch: null });
      notify({
        tone: "success",
        text: C.patch.applied,
        action: {
          label: C.patch.undoAction,
          run: () => {
            const snap = desktopStore.get().adoptedUndo;
            if (!snap || snap.chapter !== docId) return;
            const undoPromise =
              snap.target.mode === "toutiao"
                ? desktop
                    .workbench("toutiao.draft.get", { articleDir: snap.target.path })
                    .then((cur) =>
                      desktop.workbench("toutiao.draft.save", {
                        articleDir: snap.target.path,
                        title: snap.title || undefined,
                        body: snap.body,
                        ...(cur.revision ? { revision: cur.revision } : {}),
                      }),
                    )
                : desktop
                    .workbench("fanqie.chapter.get", {
                      work: snap.target.path,
                      chapter: snap.chapter,
                    })
                    .then((cur) =>
                      desktop.workbench("fanqie.chapter.save", {
                        work: snap.target.path,
                        chapter: snap.chapter,
                        base: cur.revision,
                        body: snap.body,
                        title: snap.title || undefined,
                        allowEmpty: true,
                      }),
                    );
            void undoPromise
              .then(() => {
                desktopStore.set({ adoptedUndo: null });
                notify({ tone: "info", text: C.patch.undoApplied });
              })
              .catch(notifyError);
          },
        },
      });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  if (!sameDoc) {
    return (
      <aside className="zz-patch-bar" data-testid="inline-patch-banner">
        <div className="zz-patch-bar__head">
          <span className="zz-patch-bar__title">
            <Sparkles size={14} aria-hidden="true" />
            {C.patch.title}
          </span>
          <div className="zz-patch-bar__actions">
            {onJumpDoc ? (
              <Button size="xs" variant="soft" onClick={() => onJumpDoc(patchDocId)}>
                {C.patch.jumpChapter(patchDocId)}
                <ArrowRight size={12} aria-hidden="true" />
              </Button>
            ) : null}
            <IconButton
              size="xs"
              variant="ghost"
              label={C.patch.dismiss}
              data-testid="inline-patch-dismiss"
              icon={<X size={13} />}
              onClick={dismiss}
            />
          </div>
        </div>
        <p className="zz-patch-bar__meta">
          {C.patch.otherChapterHint(patchDocId)}
          {pendingPatch.rationale ? ` · ${pendingPatch.rationale}` : ""}
        </p>
      </aside>
    );
  }

  const warning = editing
    ? C.patch.editConflict
    : match && !match.ok
      ? match.reason === "ambiguous"
        ? C.patch.ambiguous(match.occurrences)
        : C.patch.notFound
      : "";

  return (
    <aside className="zz-patch-bar" data-testid="inline-patch-banner">
      <div className="zz-patch-bar__head">
        <span className="zz-patch-bar__title">
          <Sparkles size={14} aria-hidden="true" />
          {C.patch.title}
        </span>
        <div className="zz-patch-bar__actions">
          <Button
            size="xs"
            variant="ghost"
            data-testid="inline-patch-dismiss"
            disabled={busy}
            onClick={dismiss}
          >
            {C.patch.dismiss}
          </Button>
          <Button
            size="xs"
            variant="decide"
            data-testid="inline-patch-accept"
            loading={busy}
            disabled={readonly || editing || noChange || !match?.ok}
            onClick={() => void acceptPatch()}
          >
            <Check size={12} aria-hidden="true" />
            {C.patch.accept}
          </Button>
        </div>
      </div>

      {pendingPatch.rationale ? (
        <p className="zz-patch-bar__meta">
          <em>{C.patch.rationaleLabel}</em>
          {`：${pendingPatch.rationale}`}
        </p>
      ) : null}

      <div className="zz-patch-bar__diff">
        {segs.map((seg, idx) =>
          seg.kind === "del" ? (
            <del key={idx} className="zz-diff-del">
              {seg.text}
            </del>
          ) : seg.kind === "add" ? (
            <ins key={idx} className="zz-diff-add">
              {seg.text}
            </ins>
          ) : (
            <React.Fragment key={idx}>{seg.text}</React.Fragment>
          ),
        )}
      </div>

      {warning ? (
        <p className="zz-patch-bar__warn" role="status">
          {warning}
        </p>
      ) : null}
    </aside>
  );
}
