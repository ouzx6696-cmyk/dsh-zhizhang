import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  FolderKanban,
  Library,
  Moon,
  Newspaper,
  PanelLeft,
  PenLine,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun,
} from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Brand, IconButton, Menu } from "@zhizhang/ui/primitives";
import {
  canLeave,
  modelReady,
  openSettings,
  saveSettings,
  select,
  startCreate,
  navigate,
} from "../../state/controller";
import { toggleShelf } from "../../state/layout";
import {
  baseName,
  desktopStore,
  joinPath,
  sameTarget,
  useDesktopShallow,
  type AppRoute,
} from "../../state/store";
import { useSystemDark } from "../../app/useAppearance";
import { run } from "../../format";
import { ArticleList, ChapterList } from "../writing/RailLists";
import { QuietFooter, targetMenu } from "./LeftRailParts";

const set = desktopStore.set;

/**
 * 浮岛工坊 5.0 左栏（292px = 56px 全局图标轨 + 236px 纯净书架）：
 * 左侧图标轨承载品牌印章、模式切换、资源库/总览与底部搜索/模型/主题/设置；
 * 右侧纯净书架展示书名、真实简介（plan/premise.md）、进度条与直出章节/文章列表。
 */
export function LeftRail() {
  const {
    selected,
    targets,
    routeKind,
    stagedChapters,
    chapters,
    articles,
    articlesLoading,
    articlesError,
    focusChapter,
    compare,
    configured,
    readonly,
    toutiaoRoot,
    theme,
    shelfOpen,
    ready,
  } = useDesktopShallow((s) => ({
    selected: s.selected,
    targets: s.targets,
    routeKind: s.route.kind,
    stagedChapters: s.stagedChapters,
    chapters: s.chapters,
    articles: s.articles,
    articlesLoading: s.articlesLoading,
    articlesError: s.articlesError,
    focusChapter: s.focus.chapter ?? "",
    compare: s.route.kind === "compare" ? s.route.request : null,
    configured: Boolean(s.workspace?.configured),
    readonly: Boolean(s.workspace?.readonly),
    toutiaoRoot: s.workspace?.roots.toutiao ?? "",
    theme: s.settings?.appearance.theme ?? "light",
    shelfOpen: s.shelfOpen,
    ready: modelReady(s.settings),
  }));
  const [menuOpen, setMenuOpen] = useState(false);

  const awaiting = Object.keys(stagedChapters).length > 0;
  const mode = selected?.target.mode ?? "fanqie";
  const inStudio = Boolean(selected && routeKind !== "hub" && routeKind !== "library");
  const awaitingIds = useMemo(() => {
    const ids = new Set<string>(Object.keys(stagedChapters));
    if (compare && selected && compare.target.path === selected.target.path && compare.chapter) {
      ids.add(compare.chapter);
    }
    return ids;
  }, [stagedChapters, compare, selected]);
  const totalWords = useMemo(() => chapters.reduce((sum, c) => sum + c.wordCount, 0), [chapters]);
  const activeArticleId = selected?.target.mode === "toutiao" ? baseName(selected.target.path) : "";

  const selectChapterFromRail = useCallback((id: string) => {
    void run(() => navigate({ kind: "writing", chapterId: id }));
  }, []);

  const selectArticleFromRail = (id: string) =>
    run(async () => {
      if (id === activeArticleId) {
        set({ route: { kind: "writing" } });
        return;
      }
      if (!toutiaoRoot || !(await canLeave())) return;
      await select({ mode: "toutiao", path: joinPath(toutiaoRoot, id) }, {}, false);
    });
  const sysDark = useSystemDark();
  const isDark = theme === "dark" || (theme === "system" && sysDark);

  useEffect(() => {
    document.title = awaiting ? `${C.topbar.awaitingPrefix}${COPY["app.name"]}` : COPY["app.name"];
  }, [awaiting]);

  const switchMode = (nextMode: "fanqie" | "toutiao") => {
    if (selected?.target.mode === nextMode && inStudio) return;
    const match = targets.find((t) => t.target.mode === nextMode);
    if (match) {
      run(() => select(match.target));
    } else {
      startCreate(nextMode);
    }
  };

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

  const navTo = (next: AppRoute) => {
    void run(() => navigate(next));
  };

  const chaptersTotal = selected?.chapterCount ?? 0;
  const chaptersFinal = selected?.finalCount ?? 0;
  const progressPct =
    chaptersTotal > 0 ? Math.min(100, Math.round((chaptersFinal / chaptersTotal) * 100)) : 0;

  return (
    <aside className="zz-rail" data-testid="left-rail" aria-label={C.topbar.views}>
      {/* 1. 极窄 56px 全局图标轨：品牌 SVG 印章 + 全局模式/资源入口 + 底部工具 */}
      <nav className="zz-rail-dock" aria-label={C.rail.modeSwitchLabel}>
        <button
          type="button"
          className="zz-rail-dock__brand"
          onClick={() => navTo({ kind: "hub" })}
          title={C.topbar.brandHome}
          aria-label={C.topbar.brandHome}
        >
          <Brand label="" />
        </button>

        <div className="zz-rail-dock__group" role="tablist" aria-label={C.rail.modeSwitchLabel}>
          <button
            type="button"
            role="tab"
            className="zz-rail-dock__btn"
            aria-selected={inStudio && mode === "fanqie"}
            data-testid="mode-fanqie"
            title={C.rail.modeFanqie}
            aria-label={C.rail.modeFanqie}
            onClick={() => switchMode("fanqie")}
          >
            <BookOpen size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            role="tab"
            className="zz-rail-dock__btn"
            aria-selected={inStudio && mode === "toutiao"}
            data-testid="mode-toutiao"
            title={C.rail.modeToutiao}
            aria-label={C.rail.modeToutiao}
            onClick={() => switchMode("toutiao")}
          >
            <Newspaper size={17} aria-hidden="true" />
          </button>
        </div>

        <span className="zz-rail-dock__sep" aria-hidden="true" />

        <div className="zz-rail-dock__group">
          {selected ? (
            <button
              type="button"
              className="zz-rail-dock__btn"
              data-testid="rail-writing"
              aria-current={inStudio ? "page" : undefined}
              title={C.topbar.viewWriting}
              aria-label={C.topbar.viewWriting}
              onClick={() => navTo({ kind: "writing" })}
            >
              <PenLine size={16} aria-hidden="true" />
            </button>
          ) : null}
          {configured ? (
            <button
              type="button"
              className="zz-rail-dock__btn"
              data-testid="view-warehouse"
              aria-current={routeKind === "library" ? "page" : undefined}
              title={C.topbar.viewWarehouse}
              aria-label={C.topbar.viewWarehouse}
              onClick={() => navTo({ kind: "library" })}
            >
              <Library size={17} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="zz-rail-dock__btn"
            data-testid="view-hub"
            aria-current={routeKind === "hub" ? "page" : undefined}
            title={C.topbar.viewHub}
            aria-label={C.topbar.viewHub}
            onClick={() => navTo({ kind: "hub" })}
          >
            <FolderKanban size={17} aria-hidden="true" />
          </button>
          {!inStudio ? (
            <IconButton
              size="sm"
              variant="ghost"
              data-testid="shelf-toggle"
              label={C.topbar.toggleShelf}
              pressed={shelfOpen}
              icon={<PanelLeft size={16} />}
              onClick={toggleShelf}
            />
          ) : null}
        </div>

        <span className="zz-rail-dock__spacer" aria-hidden="true" />

        <div className="zz-rail-dock__group">
          <button
            type="button"
            className="zz-rail-dock__btn"
            data-testid="open-palette"
            title={`${C.rail.searchPlaceholder} (${C.rail.searchShortcut})`}
            aria-label={C.rail.searchPlaceholder}
            onClick={() => set({ paletteOpen: true })}
          >
            <Search size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="zz-model-dot"
            data-testid="model-status"
            data-ready={ready}
            title={ready ? C.topbar.modelReady : C.topbar.modelMissing}
            aria-label={ready ? C.topbar.modelReady : C.topbar.modelMissing}
            onClick={() => openSettings("models")}
          >
            <span aria-hidden="true" />
          </button>
          <IconButton
            size="sm"
            variant="ghost"
            data-testid="theme-toggle"
            label={isDark ? C.rail.themeLight : C.rail.themeDark}
            icon={isDark ? <Sun size={16} /> : <Moon size={16} />}
            onClick={toggleTheme}
          />
          <IconButton
            size="sm"
            variant="ghost"
            data-testid="open-settings"
            label={C.topbar.settings}
            icon={<SettingsIcon size={16} />}
            onClick={() => openSettings()}
          />
        </div>
      </nav>

      {/* 2. 纯净作品章节夹：书名 + 简介卡片（无假封面） + 章节/文章目录 + 静默底栏 */}
      {shelfOpen ? (
        <div className="zz-rail-binder" data-testid="rail-shelf">
          <div className="zz-rail__work zz-menu-root">
            <button
              type="button"
              className="zz-rail__work-trigger"
              data-testid="target-switch"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={!configured}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <span className="zz-rail__work-head">
                <strong className="zz-rail__work-title" data-testid="target-label">
                  {selected?.label ?? C.topbar.pickTarget}
                </strong>
                <ChevronDown size={14} className="zz-rail__chev" aria-hidden="true" />
              </span>
              {selected?.premise ? (
                <span className="zz-rail__work-premise">{selected.premise}</span>
              ) : null}
              {selected ? (
                <span className="zz-rail__work-sub">
                  {selected.kind === "work"
                    ? C.hub.chaptersCount(chaptersTotal, chaptersFinal)
                    : selected.qaScore !== undefined
                      ? C.hub.qaBadge(selected.qaScore)
                      : selected.genre || C.topbar.articles}
                </span>
              ) : null}
              {selected?.kind === "work" && chaptersTotal > 0 ? (
                <span className="zz-rail__progress" aria-hidden="true">
                  <span style={{ width: `${Math.max(progressPct, 6)}%` }} />
                </span>
              ) : null}
            </button>
            {menuOpen ? (
              <div data-testid="target-menu" className="zz-rail__target-menu">
                <Menu
                  label={C.topbar.pickTarget}
                  items={targetMenu(targets, selected)}
                  onClose={() => setMenuOpen(false)}
                />
              </div>
            ) : null}
          </div>

          <div className="zz-rail__scroll">
            {inStudio && mode === "fanqie" ? (
              <nav className="zz-rail-chapters" aria-label={C.fanqie.chapters}>
                <header className="zz-nav-head">
                  <h2>
                    {C.fanqie.chapters}
                    <span className="zz-nav-head__count">{chapters.length}</span>
                  </h2>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    label={C.fanqie.newChapter}
                    data-testid="new-chapter"
                    disabled={readonly}
                    icon={<Plus size={14} />}
                    onClick={() => set({ newChapterOpen: true })}
                  />
                </header>
                <div className="zz-nav-body">
                  <ChapterList
                    chapters={chapters}
                    selectedId={focusChapter}
                    awaitingIds={awaitingIds}
                    onSelect={selectChapterFromRail}
                  />
                </div>
                {chapters.length ? (
                  <footer className="zz-nav-foot">
                    {C.fanqie.navTotal(chapters.length, totalWords)}
                  </footer>
                ) : null}
              </nav>
            ) : inStudio && mode === "toutiao" ? (
              <nav className="zz-rail-chapters" aria-label={W.list.articleNav}>
                <header className="zz-nav-head">
                  <h2>
                    {C.topbar.articles}
                    <span className="zz-nav-head__count">{articles.length}</span>
                  </h2>
                  <IconButton
                    size="xs"
                    variant="ghost"
                    label={C.create.newArticle}
                    disabled={readonly}
                    data-testid="new-article-rail"
                    icon={<Plus size={14} />}
                    onClick={() => startCreate("toutiao")}
                  />
                </header>
                <div className="zz-nav-body">
                  <ArticleList
                    rows={articles}
                    selectedId={activeArticleId}
                    loading={articlesLoading}
                    error={articlesError}
                    onSelect={selectArticleFromRail}
                  />
                </div>
              </nav>
            ) : (
              <div className="zz-rail__recent">
                <div className="zz-rail__section-head">{C.rail.recentTargets}</div>
                {targets.length ? (
                  <ul className="zz-rail__recent-list">
                    {targets.slice(0, 8).map((item) => (
                      <li key={item.target.mode + item.target.path}>
                        <button
                          type="button"
                          className="zz-rail__nav-link"
                          aria-current={
                            sameTarget(item.target, selected?.target) ? "page" : undefined
                          }
                          onClick={() => run(() => select(item.target))}
                        >
                          <span className="zz-rail__nav-text">{item.label}</span>
                          <span className="zz-rail__nav-meta">
                            {item.kind === "work"
                              ? C.fanqie.boardChapters(item.chapterCount ?? 0)
                              : item.genre || C.topbar.articles}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="zz-rail__empty">{C.rail.noTargetsHint}</p>
                )}
              </div>
            )}
          </div>

          <footer className="zz-rail__foot">
            <QuietFooter />
          </footer>
        </div>
      ) : null}
    </aside>
  );
}
