import React, { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Skeleton } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { ChapterHistorySnapshot } from "@zhizhang/fanqie";
import { askConfirm } from "../../state/confirm";
import { canLeave } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { notifyError } from "../../format";
import { buildParagraphDiff } from "../canvas/compare-diff";

function formatStamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CompanionHistoryTab({
  workPath,
  chapterId,
  currentBody,
  currentRevision,
  readonly,
  onRestored,
}: {
  workPath: string;
  chapterId: string;
  currentBody: string;
  currentRevision: string;
  readonly: boolean;
  onRestored: () => Promise<void>;
}) {
  const [snapshots, setSnapshots] = useState<ChapterHistorySnapshot[] | null>(null);
  const [activeFile, setActiveFile] = useState("");
  const [snapDetail, setSnapDetail] = useState<{
    fileName: string;
    title: string;
    body: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const listGuard = useRequestGuard(`${workPath}:${chapterId}`);
  const detailGuard = useRequestGuard(`${workPath}:${chapterId}:${activeFile}`);

  const loadList = useCallback(async () => {
    if (!chapterId) {
      setSnapshots([]);
      return;
    }
    const isCurrent = listGuard();
    try {
      const res = await desktop.workbench("fanqie.chapter.history", {
        work: workPath,
        chapter: chapterId,
      });
      if (!isCurrent()) return;
      setSnapshots(res.snapshots);
      setActiveFile((prev) =>
        prev && res.snapshots.some((s) => s.fileName === prev)
          ? prev
          : (res.snapshots[0]?.fileName ?? ""),
      );
    } catch (err) {
      if (isCurrent()) notifyError(err);
    }
  }, [workPath, chapterId, listGuard]);

  useEffect(() => {
    setSnapDetail(null);
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!activeFile || !chapterId) {
      setSnapDetail(null);
      return;
    }
    const isCurrent = detailGuard();
    desktop
      .workbench("fanqie.chapter.history", {
        work: workPath,
        chapter: chapterId,
        snapshot: activeFile,
      })
      .then((res) => {
        if (!isCurrent()) return;
        if (res.body !== undefined) {
          setSnapDetail({
            fileName: res.fileName ?? activeFile,
            title: res.title ?? "",
            body: res.body,
          });
        }
      })
      .catch((err) => {
        if (isCurrent()) notifyError(err);
      });
  }, [workPath, chapterId, activeFile, detailGuard]);

  const diff = useMemo(
    () => (snapDetail ? buildParagraphDiff(currentBody, snapDetail.body) : null),
    [currentBody, snapDetail],
  );
  const addedCount = diff ? diff.added + diff.modified : 0;
  const removedCount = diff ? diff.removed + diff.modified : 0;

  const restore = async () => {
    if (!snapDetail || readonly || busy) return;
    if (!(await canLeave())) return;
    if (!(await askConfirm({ message: C.companion.historyRestoreConfirm, danger: true }))) return;
    setBusy(true);
    try {
      await desktop.workbench("fanqie.chapter.save", {
        work: workPath,
        chapter: chapterId,
        base: currentRevision,
        body: snapDetail.body,
        ...(snapDetail.title ? { title: snapDetail.title } : {}),
        allowEmpty: snapDetail.body.trim().length === 0,
      });
      notify({ tone: "success", text: C.companion.historyRestored });
      await onRestored();
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!snapshots) return <Skeleton lines={4} />;
  if (snapshots.length === 0) return <p className="zz-muted">{C.companion.historyEmpty}</p>;

  return (
    <div className="zz-stack" data-testid="companion-history-tab">
      <ul className="zz-ref-list">
        {snapshots.map((snap) => (
          <li key={snap.fileName}>
            <button
              type="button"
              className="zz-companion__hist-btn"
              data-active={snap.fileName === activeFile}
              onClick={() => setActiveFile(snap.fileName)}
            >
              <strong>
                {C.companion.historyVersionTitle(formatStamp(snap.savedAt), snap.wordCount)}
              </strong>
              <span className="zz-muted">{snap.revision}</span>
            </button>
          </li>
        ))}
      </ul>

      {snapDetail && diff ? (
        <div className="zz-companion__hist-preview">
          <div className="zz-companion__sec-head">
            <span className="zz-muted">
              {addedCount > 0 || removedCount > 0
                ? C.companion.historyDiffSummary(addedCount, removedCount)
                : C.companion.historyUnchanged}
            </span>
            <Button
              size="xs"
              variant="primary"
              data-testid="companion-history-restore"
              loading={busy}
              disabled={readonly}
              onClick={() => void restore()}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {C.companion.historyRestore}
            </Button>
          </div>
          <div className="zz-companion__diff-list">
            {diff.rows
              .filter((r) => r.kind !== "same")
              .slice(0, 8)
              .map((row) => (
                <div key={row.index} className="zz-companion__diff-row" data-status={row.kind}>
                  {row.official ? <p className="zz-companion__diff-del">− {row.official}</p> : null}
                  {row.candidate ? (
                    <p className="zz-companion__diff-add">+ {row.candidate}</p>
                  ) : null}
                </div>
              ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
