import React, { useEffect, useState } from "react";
import { mergeWritingProfile, type WritingProfile } from "@zhizhang/fanqie/schemas";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Dialog, Skeleton } from "@zhizhang/ui/primitives";
import { notifyError } from "../../format";
import { desktop } from "../../state/desktop";
import { desktopStore } from "../../state/store";
import { WritingProfileFields } from "./WritingProfileFields";
import { writingProfileValidationErrors } from "./writing-profile-validation";

/** 目录底部常驻「本书写法」弹窗：独立调整故事类型、叙述风格、兑现节奏与作者约定。 */
export function WritingProfileDialog({
  workPath,
  workTitle,
  initial,
  readonly,
  onClose,
}: {
  workPath: string;
  workTitle: string;
  initial?: WritingProfile;
  readonly: boolean;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<WritingProfile>(initial ?? {});
  const [loading, setLoading] = useState(!initial);
  const [saving, setSaving] = useState(false);
  const invalid = writingProfileValidationErrors(draft).length > 0;

  useEffect(() => {
    if (initial) {
      setDraft(initial);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    desktop
      .workbench("fanqie.snapshot", { work: workPath })
      .then((snap) => {
        if (!alive) return;
        setDraft(snap.writing ?? {});
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoading(false);
        notifyError(err);
      });
    return () => {
      alive = false;
    };
  }, [workPath, initial]);

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    try {
      const saved = await desktop.workbench("fanqie.work.settings", {
        work: workPath,
        writing: draft,
      });
      const nextWriting = mergeWritingProfile(draft, saved.writing);
      desktopStore.set((s) => ({
        revisions: { ...s.revisions, rows: s.revisions.rows + 1 },
        ...(s.activeChapterDoc && s.activeChapterDoc.workPath === workPath
          ? {
              activeChapterDoc: {
                ...s.activeChapterDoc,
                writing: nextWriting,
                pace: nextWriting?.pace || undefined,
              },
            }
          : {}),
      }));
      notify({ tone: "success", text: C.outlineBoard.writing.saved });
      onClose();
    } catch (err) {
      notifyError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={C.outlineBoard.writing.title}
      description={workTitle}
      closeLabel={COPY.close}
      size="md"
      testId="writing-profile-dialog"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            {COPY.cancel}
          </Button>
          {!readonly ? (
            <Button
              variant="primary"
              loading={saving}
              disabled={loading || invalid}
              data-testid="writing-profile-save"
              onClick={() => void save()}
            >
              {C.outlineBoard.save}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="zz-writing-profile-dialog">
        <p className="zz-writing-profile-dialog__note">{C.outlineBoard.writing.subtitle}</p>
        {loading ? (
          <Skeleton lines={5} />
        ) : (
          <WritingProfileFields value={draft} onChange={setDraft} open disabled={readonly} />
        )}
      </div>
    </Dialog>
  );
}
