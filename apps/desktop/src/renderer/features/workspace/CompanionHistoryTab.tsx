import React, { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw } from "lucide-react";
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Skeleton } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { ChapterHistorySnapshot } from "@zhizhang/fanqie";
import { askConfirm } from "../../state/confirm";
import { requireSavedEditor } from "../../state/editor-policy";
import { desktopStore } from "../../state/store";
import { desktop } from "../../state/desktop";
import { errorText, notifyError } from "../../format";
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
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const listGuard = useRequestGuard(`${workPath}:${chapterId}`);
  const detailGuard = useRequestGuard(`${workPath}:${chapterId}:${activeFile}`);

  const loadList = useCallback(async () => {
    if (!chapterId) {
      setSnapshots([]);
      return;
    }
    setError("");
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
      if (isCurrent()) setError(errorText(err));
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
    setError("");
    setSnapDetail(null);
    const isCurrent = detailGuard();
    desktop
      .workbench("fanqie.chapter.history", {
        work: workPath,
        chapter: chapterId,
        snapshot: activeFile,
      })
      .then((res) => {
        if (!isCurrent()) return;
        if (res.body === undefined || res.fileName !== activeFile)
          setError(W.editor.historyUnavailable);
        else {
          setSnapDetail({
            fileName: activeFile,
            title: res.title ?? "",
            body: res.body,
          });
        }
      })
      .catch((err) => {
        if (isCurrent()) setError(errorText(err));
      });
  }, [workPath, chapterId, activeFile, detailGuard, retry]);

  const diff = useMemo(
    () =>
      snapDetail?.fileName === activeFile ? buildParagraphDiff(currentBody, snapDetail.body) : null,
    [currentBody, snapDetail, activeFile],
  );
  const addedCount = diff ? diff.added + diff.modified : 0;
  const removedCount = diff ? diff.removed + diff.modified : 0;

  const restore = async () => {
    if (
      !snapDetail ||
      snapDetail.fileName !== activeFile ||
      !currentRevision ||
      readonly ||
      busy ||
      !requireSavedEditor()
    )
      return;
    const isCurrent = detailGuard();
    if (!(await askConfirm({ message: C.companion.historyRestoreConfirm, danger: true }))) return;
    const doc = desktopStore.get().activeChapterDoc;
    if (
      !isCurrent() ||
      !requireSavedEditor() ||
      doc?.workPath !== workPath ||
      doc.chapterId !== chapterId ||
      doc.revision !== currentRevision
    )
      return;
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
      if (isCurrent()) await onRestored();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const retryView = error ? (
    <div role="alert">
      <p>{error}</p>
      <Button size="xs" onClick={() => (snapshots ? setRetry((v) => v + 1) : void loadList())}>
        {W.editor.retry}
      </Button>
    </div>
  ) : null;
  if (!snapshots) return retryView ?? <Skeleton lines={4} />;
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
              aria-pressed={snap.fileName === activeFile}
              disabled={busy}
              onClick={() => {
                if (snap.fileName === activeFile) return;
                setSnapDetail(null);
                setError("");
                setActiveFile(snap.fileName);
              }}
            >
              <strong>
                {C.companion.historyVersionTitle(formatStamp(snap.savedAt), snap.wordCount)}
              </strong>
              <span className="zz-muted">{snap.revision}</span>
            </button>
          </li>
        ))}
      </ul>

      {retryView ?? (!snapDetail && activeFile ? <Skeleton lines={3} /> : null)}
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
              disabled={readonly || busy || !currentRevision}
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
