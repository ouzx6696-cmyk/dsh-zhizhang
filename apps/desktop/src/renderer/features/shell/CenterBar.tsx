import { moveTabFocus } from "../../state/tab-navigation";
import { requireSavedEditor } from "../../state/editor-policy";
import { undoAdoption } from "../../state/undo-adoption";
import React, { useMemo, useState } from "react";
import {
  BookOpen,
  FilePenLine,
  ListTree,
  NotebookTabs,
  ChevronDown,
  Columns2,
  Download,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  RotateCcw,
  Settings as SettingsIcon,
  Sun,
} from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Brand, Button, IconButton, Menu, type MenuItem } from "@zhizhang/ui/primitives";
import type { ExportRequest, TargetItem } from "../../../shared/views";
import { useSystemDark } from "../../app/useAppearance";
import {
  modelReady,
  navigate,
  openActReadForPosition,
  openCompare,
  openSettings,
  saveSettings,
  select,
  startCreate,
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
  if (!target || !requireSavedEditor()) return;
  const visible = desktopStore.get().activeChapterDoc;
  if (target.mode === "fanqie" && visible?.workPath === target.path && visible.revision)
    request = { ...request, visibleChapter: { id: visible.chapterId, revision: visible.revision } };
  const payload =
    target.mode === "fanqie" && !request.preview && request.finalOnly !== false
      ? { ...request, finalOnly: true, strict: request.strict ?? true }
      : request;
  const result = await desktop.exportFile(target, payload);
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
 * 静墨书案 6.0 统一顶栏：品牌印章与主菜单（收拢原 56px 图标轨全部全局入口）+ 目录开关 +
 * 作品视图切换（正文 / 连读 / 大纲 / 设定 / 对照）+ 模型状态 / 主题 / 专注 / 伴写栏开关。
 */
export function CenterBar({ item }: { item: TargetItem | null }) {
  const {
    activeChapter,
    view,
    stagedChapters,
    compare,
    actRead,
    chapters,
    targets,
    selected,
    configured,
    zenMode,
    dockOpen,
    inspectorTab,
    shelfOpen,
    adoptedUndo,
    theme,
    ready,
  } = useDesktopShallow((s) => ({
    activeChapter: s.focus.chapter ?? "",
    view: s.route.kind,
    stagedChapters: s.stagedChapters,
    compare: s.route.kind === "compare" ? s.route.request : null,
    actRead: s.route.kind === "act-read",
    chapters: s.chapters,
    targets: s.targets,
    selected: s.selected,
    configured: Boolean(s.workspace?.configured),
    zenMode: s.zenMode,
    dockOpen: s.dockOpen,
    inspectorTab: s.inspectorTab,
    shelfOpen: s.shelfOpen,
    adoptedUndo: s.adoptedUndo,
    theme: s.settings?.appearance.theme ?? "light",
    ready: modelReady(s.settings),
  }));
  const [brandMenuOpen, setBrandMenuOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const sysDark = useSystemDark();
  const isDark = theme === "dark" || (theme === "system" && sysDark);

  const stagedCandidateId = activeChapter ? stagedChapters[activeChapter] : undefined;
  const comparing = Boolean(item && compare && sameTarget(compare.target, item.target));
  const hasCompare = Boolean(
    item && (stagedCandidateId || comparing) && item.target.mode === "fanqie",
  );
  const isFanqie = item?.target.mode === "fanqie";
  const pendingBible = item?.pendingBible ?? 0;
  const activePos = useMemo(() => {
    return chapters.find((c) => c.id === activeChapter)?.position ?? 1;
  }, [chapters, activeChapter]);

  const toggleTheme = () => {
    const curSettings = desktopStore.get().settings;
    if (!curSettings) return;
    const nextTheme = isDark ? "light" : "dark";
    run(() =>
      saveSettings({
        appearance: { ...curSettings.appearance, theme: nextTheme },
      }),
    );
  };

  const brandMenuItems = useMemo<MenuItem[]>(() => {
    const items: MenuItem[] = [
      {
        id: "hub",
        label: C.topbar.viewHub,
        onSelect: () => run(() => navigate({ kind: "hub" })),
      },
    ];
    if (configured) {
      items.push({
        id: "library",
        label: item ? (
          <span data-testid="view-library">{C.topbar.viewWarehouse}</span>
        ) : (
          C.topbar.viewWarehouse
        ),
        onSelect: () => run(() => navigate({ kind: "library" })),
      });
    }
    if (selected && !item) {
      items.push({
        id: "resume-writing",
        label: `${C.topbar.viewWriting} · ${selected.label}`,
        onSelect: () => run(() => navigate({ kind: "writing" })),
      });
    }
    if (configured) {
      items.push({ id: "sep-targets", label: "", separator: true });
      items.push({ id: "h-switch", label: C.topbar.pickTarget, heading: true });
      for (const t of targets.slice(0, 6)) {
        items.push({
          id: `t-${t.target.mode}-${t.target.path}`,
          label: t.label,
          onSelect: () => run(() => select(t.target)),
        });
      }
      items.push(
        { id: "new-work", label: C.create.newWork, onSelect: () => startCreate("fanqie") },
        { id: "new-article", label: C.create.newArticle, onSelect: () => startCreate("toutiao") },
      );
    }
    items.push(
      { id: "sep-tools", label: "", separator: true },
      {
        id: "palette",
        label: C.rail.searchPlaceholder,
        shortcut: C.rail.searchShortcut,
        onSelect: () => set({ paletteOpen: true }),
      },
      {
        id: "settings",
        label: item ? (
          <span data-testid="settings-open">{C.topbar.settings}</span>
        ) : (
          C.topbar.settings
        ),
        shortcut: "Ctrl ,",
        onSelect: () => openSettings(),
      },
    );
    return items;
  }, [configured, item, selected, targets]);

  const exportOptions: Array<{ id: string; label: string; request: ExportRequest }> =
    item?.target.mode === "toutiao"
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
          {
            id: "txt",
            label: C.topbar.exportFormat.txt,
            request: { format: "txt", finalOnly: true, strict: true },
          },
          {
            id: "txt-chinese",
            label: C.topbar.exportFormat.txtChinese,
            request: { format: "txt", numberFormat: "chinese", finalOnly: true, strict: true },
          },
          {
            id: "txt-preview",
            label: C.topbar.exportFormat.txtPreview,
            request: { format: "txt", finalOnly: false, strict: false, preview: true },
          },
          {
            id: "docx",
            label: C.topbar.exportFormat.docx,
            request: { format: "docx", finalOnly: true, strict: true },
          },
          {
            id: "docx-chinese",
            label: C.topbar.exportFormat.docxChinese,
            request: { format: "docx", numberFormat: "chinese", finalOnly: true, strict: true },
          },
          {
            id: "docx-preview",
            label: C.topbar.exportFormat.docxPreview,
            request: { format: "docx", finalOnly: false, strict: false, preview: true },
          },
          {
            id: "copy",
            label: C.topbar.exportFormat.copy,
            request: { format: "copy", finalOnly: true, strict: true },
          },
        ];

  const canUndo = Boolean(
    item &&
    adoptedUndo &&
    sameTarget(adoptedUndo.target, item.target) &&
    (!activeChapter || adoptedUndo.chapter === activeChapter),
  );

  const performUndo = async () => {
    if (!adoptedUndo) return;
    setUndoing(true);
    try {
      if (!(await undoAdoption(adoptedUndo))) return;
      notify({ tone: "success", text: C.rail.undoneAdopt });
    } catch (err) {
      notifyError(err);
    } finally {
      setUndoing(false);
    }
  };

  return (
    <header className="zz-centerbar" data-testid="center-bar" data-zen={zenMode ? "on" : "off"}>
      <div className="zz-centerbar__left">
        {!zenMode ? (
          <>
            <div className="zz-header__brand-group zz-menu-root">
              <button
                type="button"
                className="zz-header__brand"
                data-testid="view-hub"
                aria-current={view === "hub" ? "page" : undefined}
                title={C.topbar.brandHome}
                onClick={() => run(() => navigate({ kind: "hub" }))}
              >
                <Brand label={COPY["app.name"]} />
              </button>
              <button
                type="button"
                className="zz-header__brand-caret"
                data-testid="brand-menu-trigger"
                aria-label={C.topbar.brandMenu}
                aria-haspopup="menu"
                aria-expanded={brandMenuOpen}
                onClick={() => setBrandMenuOpen((v) => !v)}
              >
                <ChevronDown size={13} aria-hidden="true" />
              </button>
              {brandMenuOpen ? (
                <div className="zz-header__brand-menu" data-testid="brand-menu">
                  <Menu
                    label={C.topbar.brandMenu}
                    items={brandMenuItems}
                    onClose={() => setBrandMenuOpen(false)}
                  />
                </div>
              ) : null}
            </div>

            <span className="zz-centerbar__vsep" aria-hidden="true" />

            <button
              type="button"
              className="zz-header__pill-btn"
              data-testid="shelf-toggle"
              aria-pressed={shelfOpen}
              title={C.topbar.toggleShelf}
              onClick={toggleShelf}
            >
              <PanelLeft size={14} aria-hidden="true" />
              <span className="zz-centerbar__tool-label">{C.topbar.shelfLabel}</span>
            </button>
          </>
        ) : item ? (
          <span className="zz-centerbar__work">{item.label}</span>
        ) : null}

        {!zenMode && item ? (
          <nav
            className="zz-centerbar__seg zz-centerbar__views"
            role="tablist"
            onKeyDown={moveTabFocus}
            aria-label={C.topbar.views}
          >
            <button
              type="button"
              role="tab"
              data-testid="view-writing"
              aria-selected={view === "writing"}
              tabIndex={view === "writing" ? 0 : -1}
              aria-controls="zz-studio-view"
              className="zz-centerbar__seg-btn"
              onClick={() => run(() => navigate({ kind: "writing" }))}
            >
              <FilePenLine className="zz-view-icon" size={15} aria-hidden="true" />
              {C.topbar.viewWriting}
            </button>
            {isFanqie && chapters.length > 0 ? (
              <button
                type="button"
                role="tab"
                data-testid="toggle-act-read"
                aria-selected={actRead}
                tabIndex={actRead ? 0 : -1}
                aria-controls="zz-studio-view"
                className="zz-centerbar__seg-btn"
                onClick={() => run(() => openActReadForPosition(item.target.path, activePos))}
              >
                <BookOpen className="zz-view-icon" size={15} aria-hidden="true" />
                {C.topbar.viewActRead}
              </button>
            ) : null}
            <button
              type="button"
              role="tab"
              data-testid="view-board"
              aria-selected={view === "board"}
              tabIndex={view === "board" ? 0 : -1}
              aria-controls="zz-studio-view"
              className="zz-centerbar__seg-btn"
              onClick={() => run(() => navigate({ kind: "board" }))}
            >
              <ListTree className="zz-view-icon" size={15} aria-hidden="true" />
              {isFanqie ? C.topbar.viewBoard : C.topbar.viewLedger}
            </button>
            {isFanqie ? (
              <button
                type="button"
                role="tab"
                data-testid="view-bible"
                aria-selected={view === "bible"}
                tabIndex={view === "bible" ? 0 : -1}
                aria-controls="zz-studio-view"
                className="zz-centerbar__seg-btn"
                onClick={() => run(() => navigate({ kind: "bible" }))}
              >
                <NotebookTabs className="zz-view-icon" size={15} aria-hidden="true" />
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
                tabIndex={comparing ? 0 : -1}
                aria-controls="zz-studio-view"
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
        ) : !zenMode && configured ? (
          <nav className="zz-centerbar__seg zz-centerbar__views" aria-label={C.topbar.views}>
            <button
              type="button"
              className="zz-centerbar__seg-btn"
              aria-current={view === "hub" ? "page" : undefined}
              onClick={() => run(() => navigate({ kind: "hub" }))}
            >
              {C.topbar.viewHub}
            </button>
            <button
              type="button"
              className="zz-centerbar__seg-btn"
              data-testid="view-library"
              aria-current={view === "library" ? "page" : undefined}
              onClick={() => run(() => navigate({ kind: "library" }))}
            >
              {C.topbar.viewWarehouse}
            </button>
          </nav>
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

      <div className="zz-centerbar__tools">
        {item && !zenMode ? <PendingInbox item={item} /> : null}

        {!zenMode ? (
          <button
            type="button"
            className="zz-model-pill"
            data-testid="model-status"
            data-ready={ready}
            title={ready ? C.topbar.modelReady : C.topbar.modelMissing}
            aria-label={ready ? C.topbar.modelReady : C.topbar.modelMissing}
            onClick={() => openSettings("models")}
          >
            <span className="zz-model-pill__dot" aria-hidden="true" />
            <span className="zz-centerbar__tool-label">
              {ready ? C.topbar.modelReadyShort : C.topbar.modelMissingShort}
            </span>
          </button>
        ) : null}

        {!zenMode ? (
          <IconButton
            size="xs"
            variant="ghost"
            data-testid="theme-toggle"
            label={isDark ? C.rail.themeLight : C.rail.themeDark}
            icon={isDark ? <Sun size={15} /> : <Moon size={15} />}
            onClick={toggleTheme}
          />
        ) : null}

        {!zenMode && !item ? (
          <IconButton
            size="xs"
            variant="ghost"
            data-testid="settings-open"
            label={C.topbar.settings}
            icon={<SettingsIcon size={15} />}
            onClick={() => openSettings()}
          />
        ) : null}

        {item && (view === "writing" || actRead || zenMode) ? (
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
          </Button>
        ) : null}

        {item && !zenMode && view === "writing" ? (
          <Button
            size="xs"
            variant="ghost"
            title={C.topbar.viewCompanion}
            aria-label={C.topbar.viewCompanion}
            data-testid="toggle-split-ref"
            aria-pressed={dockOpen && inspectorTab !== "assistant"}
            onClick={() => toggleCompanionDrawer()}
          >
            <Columns2 size={13} aria-hidden="true" />
            <span className="zz-centerbar__tool-label">{C.topbar.viewCompanion}</span>
          </Button>
        ) : null}

        {item && !zenMode ? (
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
                  label:
                    opt.request.preview || opt.request.includeDelivery
                      ? opt.label
                      : W.editor.exportScope(opt.label, isFanqie),
                  onSelect: () => exportAs(opt.request).catch(notifyError),
                }))}
                onClose={() => setExportOpen(false)}
              />
            ) : null}
          </div>
        ) : null}

        {item && !zenMode ? (
          <button
            type="button"
            className="zz-header__pill-btn"
            data-testid="dock-toggle"
            aria-pressed={dockOpen}
            title={C.topbar.toggleDock}
            onClick={toggleDock}
          >
            <PanelRight size={14} aria-hidden="true" />
            <span className="zz-centerbar__tool-label">{C.topbar.dockLabel}</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}
