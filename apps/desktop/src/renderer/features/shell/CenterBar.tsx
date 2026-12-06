import React, { useMemo, useState } from "react";
import {
  Columns2,
  Download,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  RotateCcw,
} from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, IconButton, Kbd, Menu } from "@zhizhang/ui/primitives";
import type { ExportRequest, TargetItem } from "../../../shared/views";
import {
  openActReadForPosition,
  openCompare,
  navigate,
  toggleCompanionDrawer,
} from "../../state/controller";
import { desktop } from "../../state/desktop";
import { toggleDock, toggleShelf } from "../../state/layout";
import { desktopStore, sameTarget, useDesktopShallow } from "../../state/store";
import { triggerWebDownload } from "../../state/web-bridge";
import { notifyError, run } from "../../format";
import { PendingInbox } from "./PendingInbox";

const set = desktopStore.set;

async function exportAs(request: ExportRequest) {
  const target = desktopStore.get().selected?.target;
  if (!target) return;
  const result = await desktop.exportFile(target, request);
  if (!result) return;
  if ("copied" in result) {
    if (result.content !== undefined) {
      if (!navigator.clipboard?.writeText) {
        notify({ tone: "warning", text: C.topbar.copyFailed });
        return;
      }
      try {
        await navigator.clipboard.writeText(result.content);
      } catch {
        notify({ tone: "warning", text: C.topbar.copyFailed });
        return;
      }
    }
    notify({ tone: "success", text: C.topbar.copied(result.chars) });
    return;
  }
  if (result.downloadUrl) {
    triggerWebDownload(result.downloadUrl, result.fileName ?? result.file);
  }
  notify({
    tone: "success",
    text: C.topbar.exported(result.fileName ?? result.file),
  });
}

/**
 * 中栏统合顶条：面包屑 + 作品工作面切换（正文 / 按幕连读 / 大纲 / 设定 / 对照）+ 伴写侧屉 + 采纳撤销条 + 专注模式 + 导出 + 指挥舱开关。
 */
export function CenterBar({ item }: { item: TargetItem }) {
  const {
    activeChapter,
    focusTitle,
    focusArticle,
    view,
    stagedChapters,
    compare,
    actRead,
    chapters,
    splitRefOpen,
    zenMode,
    dockOpen,
    shelfOpen,
    adoptedUndo,
  } = useDesktopShallow((s) => ({
    activeChapter: s.focus.chapter ?? "",
    focusTitle: s.focus.title ?? "",
    focusArticle: s.focus.article ?? "",
    view: s.route.kind,
    stagedChapters: s.stagedChapters,
    compare: s.route.kind === "compare" ? s.route.request : null,
    actRead: s.route.kind === "act-read",
    chapters: s.chapters,
    splitRefOpen: s.splitRefOpen,
    zenMode: s.zenMode,
    dockOpen: s.dockOpen,
    shelfOpen: s.shelfOpen,
    adoptedUndo: s.adoptedUndo,
  }));
  const [exportOpen, setExportOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const stagedCandidateId = activeChapter ? stagedChapters[activeChapter] : undefined;
  const comparing = Boolean(compare && sameTarget(compare.target, item.target));
  const hasCompare = Boolean((stagedCandidateId || comparing) && item.target.mode === "fanqie");
  const isFanqie = item.target.mode === "fanqie";
  const pendingBible = item.pendingBible ?? 0;
  const activePos = useMemo(() => {
    const idx = chapters.findIndex((c) => c.id === activeChapter);
    return idx >= 0 ? idx + 1 : 1;
  }, [chapters, activeChapter]);

  const exportOptions: Array<{ id: string; label: string; request: ExportRequest }> =
    item.target.mode === "toutiao"
      ? [
          { id: "md", label: C.topbar.exportFormat.md, request: { format: "md" } },
          {
            id: "md-delivery",
            label: C.topbar.exportFormat.mdDelivery,
            request: { format: "md", includeDelivery: true },
          },
          { id: "txt", label: C.topbar.exportFormat.txt, request: { format: "txt" } },
          { id: "copy", label: C.topbar.exportFormat.copy, request: { format: "copy" } },
        ]
      : [
          { id: "txt", label: C.topbar.exportFormat.txt, request: { format: "txt" } },
          {
            id: "txt-chinese",
            label: C.topbar.exportFormat.txtChinese,
            request: { format: "txt", numberFormat: "chinese" },
          },
          {
            id: "txt-preview",
            label: C.topbar.exportFormat.txtPreview,
            request: { format: "txt", finalOnly: false, preview: true },
          },
          { id: "docx", label: C.topbar.exportFormat.docx, request: { format: "docx" } },
          {
            id: "docx-chinese",
            label: C.topbar.exportFormat.docxChinese,
            request: { format: "docx", numberFormat: "chinese" },
          },
          { id: "copy", label: C.topbar.exportFormat.copy, request: { format: "copy" } },
        ];

  const canUndo = Boolean(
    adoptedUndo &&
    sameTarget(adoptedUndo.target, item.target) &&
    (!activeChapter || adoptedUndo.chapter === activeChapter),
  );

  const performUndo = async () => {
    if (!adoptedUndo) return;
    setUndoing(true);
    try {
      if (adoptedUndo.target.mode === "toutiao") {
        const current = await desktop.workbench("toutiao.draft.get", {
          articleDir: adoptedUndo.target.path,
        });
        await desktop.workbench("toutiao.draft.save", {
          articleDir: adoptedUndo.target.path,
          body: adoptedUndo.body,
          title: adoptedUndo.title || undefined,
          ...(current.revision ? { revision: current.revision } : {}),
        });
      } else {
        const current = await desktop.workbench("fanqie.chapter.get", {
          work: adoptedUndo.target.path,
          chapter: adoptedUndo.chapter,
        });
        await desktop.workbench("fanqie.chapter.save", {
          work: adoptedUndo.target.path,
          chapter: adoptedUndo.chapter,
          base: current.revision,
          body: adoptedUndo.body,
          title: adoptedUndo.title || undefined,
          allowEmpty: true,
        });
      }
      set({ adoptedUndo: null });
      notify({ tone: "success", text: C.rail.undoneAdopt });
    } catch (err) {
      notifyError(err);
    } finally {
      setUndoing(false);
    }
  };

  const rawSubCrumb =
    view === "bible"
      ? C.topbar.viewBible
      : view === "board"
        ? item.target.mode === "toutiao"
          ? C.topbar.viewLedger
          : C.topbar.viewBoard
        : focusTitle || activeChapter || focusArticle || "";

  const isSameAsLabel = Boolean(rawSubCrumb && rawSubCrumb === item.label);
  const parentCrumb = isSameAsLabel
    ? item.target.mode === "toutiao"
      ? C.rail.modeToutiao
      : C.rail.modeFanqie
    : item.label;

  return (
    <header className="zz-centerbar" data-testid="center-bar">
      <div className="zz-centerbar__crumb">
        {!zenMode ? (
          <IconButton
            size="xs"
            variant="ghost"
            label={C.topbar.toggleShelf}
            pressed={shelfOpen}
            data-testid="shelf-toggle"
            icon={<PanelLeft size={14} />}
            onClick={toggleShelf}
          />
        ) : null}
        <span className="zz-centerbar__work">{parentCrumb}</span>
        {rawSubCrumb ? (
          <>
            <span className="zz-centerbar__sep" aria-hidden="true">
              ›
            </span>
            <span className="zz-centerbar__leaf">{rawSubCrumb}</span>
          </>
        ) : null}
        {canUndo ? (
          <span className="zz-centerbar__undo" data-testid="adopt-undo-bar">
            <span>{C.rail.adoptedUndoHint}</span>
            <Button
              size="xs"
              variant="text"
              data-testid="adopt-undo-btn"
              loading={undoing}
              onClick={() => void performUndo()}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {C.rail.undoAdopt}
            </Button>
          </span>
        ) : null}
      </div>

      {!zenMode ? (
        <nav
          className="zz-centerbar__seg zz-centerbar__views"
          role="tablist"
          aria-label={C.topbar.views}
        >
          <button
            type="button"
            role="tab"
            data-testid="view-writing"
            aria-selected={view === "writing"}
            className="zz-centerbar__seg-btn"
            onClick={() => run(() => navigate({ kind: "writing" }))}
          >
            {C.topbar.viewWriting}
          </button>
          {isFanqie && chapters.length > 0 ? (
            <button
              type="button"
              role="tab"
              data-testid="toggle-act-read"
              aria-selected={actRead}
              className="zz-centerbar__seg-btn"
              onClick={() => run(() => openActReadForPosition(item.target.path, activePos))}
            >
              {C.topbar.viewActRead}
            </button>
          ) : null}
          <button
            type="button"
            role="tab"
            data-testid="view-board"
            aria-selected={view === "board"}
            className="zz-centerbar__seg-btn"
            onClick={() => run(() => navigate({ kind: "board" }))}
          >
            {isFanqie ? C.topbar.viewBoard : C.topbar.viewLedger}
          </button>
          {isFanqie ? (
            <button
              type="button"
              role="tab"
              data-testid="view-bible"
              aria-selected={view === "bible"}
              className="zz-centerbar__seg-btn"
              onClick={() => run(() => navigate({ kind: "bible" }))}
            >
              {C.topbar.viewBible}
              {pendingBible > 0 ? (
                <span className="zz-centerbar__badge" data-testid="rail-bible-badge">
                  {pendingBible}
                </span>
              ) : null}
            </button>
          ) : null}
          {hasCompare ? (
            <button
              type="button"
              role="tab"
              aria-selected={comparing}
              data-testid="center-compare-tab"
              className="zz-centerbar__seg-btn"
              onClick={() => {
                if (activeChapter) void openCompare(activeChapter, stagedCandidateId);
              }}
            >
              <span className="zz-centerbar__decide-dot" aria-hidden="true" />
              {C.topbar.viewCompareShort}
            </button>
          ) : null}
        </nav>
      ) : null}

      <div className="zz-centerbar__tools">
        <PendingInbox item={item} />
        {view === "writing" ? (
          <Button
            size="xs"
            variant="ghost"
            title={C.topbar.viewCompanion}
            aria-label={C.topbar.viewCompanion}
            data-testid="toggle-split-ref"
            aria-pressed={splitRefOpen}
            onClick={() => toggleCompanionDrawer()}
          >
            <Columns2 size={13} aria-hidden="true" />
            <span className="zz-centerbar__tool-label">{C.topbar.viewCompanion}</span>
          </Button>
        ) : null}

        {view === "writing" || actRead || zenMode ? (
          <Button
            size="xs"
            variant="ghost"
            title={zenMode ? C.rail.exitFocus : `${C.rail.focusMode} (${C.rail.focusShortcut})`}
            aria-label={zenMode ? C.rail.exitFocus : `${C.rail.focusMode} ${C.rail.focusShortcut}`}
            data-testid="zen-toggle"
            aria-pressed={zenMode}
            onClick={() => set({ zenMode: !zenMode })}
          >
            {zenMode ? (
              <Minimize2 size={13} aria-hidden="true" />
            ) : (
              <Maximize2 size={13} aria-hidden="true" />
            )}
            <span className="zz-centerbar__tool-label">
              {zenMode ? C.rail.exitFocus : C.rail.focusMode}
            </span>
            {!zenMode ? <Kbd className="zz-centerbar__kbd">{C.rail.focusShortcut}</Kbd> : null}
          </Button>
        ) : null}

        <div className="zz-menu-root zz-centerbar__menu">
          <IconButton
            size="xs"
            variant="ghost"
            label={C.topbar.export}
            data-testid="export-menu"
            aria-haspopup="menu"
            aria-expanded={exportOpen}
            icon={<Download size={14} />}
            onClick={() => setExportOpen((v) => !v)}
          />
          {exportOpen ? (
            <Menu
              label={C.topbar.export}
              className="zz-menu--end"
              items={exportOptions.map((opt) => ({
                id: opt.id,
                label: opt.label,
                onSelect: () => exportAs(opt.request).catch(notifyError),
              }))}
              onClose={() => setExportOpen(false)}
            />
          ) : null}
        </div>

        {!zenMode ? (
          <IconButton
            size="xs"
            variant="ghost"
            label={C.topbar.toggleDock}
            pressed={dockOpen}
            data-testid="dock-toggle"
            icon={<PanelRight size={14} />}
            onClick={toggleDock}
          />
        ) : null}
      </div>
    </header>
  );
}
