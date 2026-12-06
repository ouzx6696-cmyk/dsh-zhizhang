import React, { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  FolderKanban,
  Library,
  Moon,
  Newspaper,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun,
} from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Brand, IconButton, Kbd, Menu } from "@zhizhang/ui/primitives";
import {
  canLeave,
  modelReady,
  openSettings,
  saveSettings,
  select,
  startCreate,
  switchView,
} from "../../state/controller";
import {
  baseName,
  desktopStore,
  joinPath,
  sameTarget,
  useDesktop,
  type MainView,
} from "../../state/store";
import { run } from "../../format";
import { ArticleList, ChapterList } from "../writing/RailLists";
import { QuietFooter, targetMenu } from "./LeftRailParts";

const set = desktopStore.set;

/**
 * 极简纸面 4.0 左栏（240px，安静的目录树与按需检查器入口）：
 * 品牌 → 番茄长篇/今日头条切换 → 搜索（Ctrl K）→ 当前作品封面与进度 →
 * 章节/文章列表（直接消费 desktopStore，无 Portal）→ 全局入口 → 本地保存状态。
 */
export function LeftRail() {
  const selected = useDesktop((s) => s.selected);
  const targets = useDesktop((s) => s.targets);
  const view = useDesktop((s) => s.view);
  const stagedChapters = useDesktop((s) => s.stagedChapters);
  const chapters = useDesktop((s) => s.chapters);
  const articles = useDesktop((s) => s.articles);
  const articlesLoading = useDesktop((s) => s.articlesLoading);
  const articlesError = useDesktop((s) => s.articlesError);
  const focusChapter = useDesktop((s) => s.focus.chapter ?? "");
  const compare = useDesktop((s) => s.compare);
  const workspace = useDesktop((s) => s.workspace);
  const settings = useDesktop((s) => s.settings);
  const [menuOpen, setMenuOpen] = useState(false);

  const readonly = Boolean(workspace?.readonly);
  const ready = modelReady(settings);
  const awaiting = Object.keys(stagedChapters).length > 0;
  const mode = selected?.target.mode ?? "fanqie";
  const inStudio = Boolean(selected && view !== "hub" && view !== "warehouse");
  const awaitingIds = useMemo(() => {
    const ids = new Set<string>(Object.keys(stagedChapters));
    if (compare && selected && compare.target.path === selected.target.path && compare.chapter) {
      ids.add(compare.chapter);
    }
    return ids;
  }, [stagedChapters, compare, selected]);
  const totalWords = useMemo(() => chapters.reduce((sum, c) => sum + c.wordCount, 0), [chapters]);
  const activeArticleId = selected?.target.mode === "toutiao" ? baseName(selected.target.path) : "";
  const toutiaoRoot = workspace?.roots.toutiao ?? "";

  const selectChapterFromRail = (id: string) => {
    set({ jumpChapterId: id, view: "writing", actRead: null, compare: null });
  };

  const selectArticleFromRail = (id: string) =>
    run(async () => {
      if (id === activeArticleId) {
        set({ view: "writing" });
        return;
      }
      if (!toutiaoRoot || !(await canLeave())) return;
      await select({ mode: "toutiao", path: joinPath(toutiaoRoot, id) }, {}, false);
    });
  const theme = settings?.appearance.theme ?? "light";
  const [sysDark, setSysDark] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSysDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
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
    if (!settings) return;
    const nextTheme = isDark ? "light" : "dark";
    run(() =>
      saveSettings({
        appearance: { ...settings.appearance, theme: nextTheme },
      }),
    );
  };

  const navTo = (nextView: MainView) => {
    void run(() => switchView(nextView));
  };

  const chaptersTotal = selected?.chapterCount ?? 0;
  const chaptersFinal = selected?.finalCount ?? 0;
  const progressPct =
    chaptersTotal > 0 ? Math.min(100, Math.round((chaptersFinal / chaptersTotal) * 100)) : 0;

  return (
    <aside className="zz-rail" data-testid="left-rail" aria-label={C.topbar.views}>
      {/* 1. 品牌与极简设置工具 */}
      <header className="zz-rail__brand">
        <button
          type="button"
          className="zz-rail__logo-btn"
          onClick={() => navTo("hub")}
          title={C.topbar.viewHub}
        >
          <Brand label={COPY["app.name"]} />
          <span className="zz-rail__wordmark">{COPY["app.name"]}</span>
        </button>
        <div className="zz-rail__brand-tools">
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
            size="xs"
            variant="ghost"
            data-testid="theme-toggle"
            label={isDark ? C.rail.themeLight : C.rail.themeDark}
            icon={isDark ? <Sun size={14} /> : <Moon size={14} />}
            onClick={toggleTheme}
          />
          <IconButton
            size="xs"
            variant="ghost"
            data-testid="open-settings"
            label={C.topbar.settings}
            icon={<SettingsIcon size={14} />}
            onClick={() => openSettings()}
          />
        </div>
      </header>

      {/* 2. 番茄长篇 / 今日头条 分段控件 */}
      <div className="zz-rail__mode" role="tablist" aria-label={C.rail.modeSwitchLabel}>
        <button
          type="button"
          role="tab"
          aria-selected={inStudio && mode === "fanqie"}
          data-testid="mode-fanqie"
          className="zz-rail__mode-btn"
          onClick={() => switchMode("fanqie")}
        >
          {C.rail.modeFanqie}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={inStudio && mode === "toutiao"}
          data-testid="mode-toutiao"
          className="zz-rail__mode-btn"
          onClick={() => switchMode("toutiao")}
        >
          {C.rail.modeToutiao}
        </button>
      </div>

      {/* 3. 搜索触发框（Ctrl K） */}
      <button
        type="button"
        className="zz-rail__search"
        data-testid="open-palette"
        onClick={() => set({ paletteOpen: true })}
      >
        <Search size={13} aria-hidden="true" />
        <span className="zz-rail__search-label">{C.rail.searchPlaceholder}</span>
        <Kbd className="zz-rail__kbd">{C.rail.searchShortcut}</Kbd>
      </button>

      {/* 4. 当前作品封面 + 进度 / 作品切换菜单 */}
      <div className="zz-rail__work zz-menu-root">
        <button
          type="button"
          className="zz-rail__work-trigger"
          data-testid="target-switch"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={!workspace?.configured}
          onClick={() => setMenuOpen((v) => !v)}
        >
          <span className="zz-rail__cover" aria-hidden="true">
            {selected?.label ? (
              <span>
                {selected.label.slice(0, 2)}
                {selected.label.length > 2 ? (
                  <>
                    <br />
                    {selected.label.slice(2, 4)}
                  </>
                ) : null}
              </span>
            ) : selected?.kind === "article" ? (
              <Newspaper size={14} />
            ) : (
              <BookOpen size={14} />
            )}
          </span>
          <span className="zz-rail__work-meta">
            <strong className="zz-rail__work-title" data-testid="target-label">
              {selected?.label ?? C.topbar.pickTarget}
            </strong>
            <span className="zz-rail__work-sub">
              {selected
                ? selected.kind === "work"
                  ? C.hub.chaptersCount(chaptersTotal, chaptersFinal)
                  : selected.qaScore !== undefined
                    ? C.hub.qaBadge(selected.qaScore)
                    : selected.genre || C.topbar.articles
                : C.rail.noTargetsHint}
            </span>
            {selected?.kind === "work" && chaptersTotal > 0 ? (
              <span className="zz-rail__progress" aria-hidden="true">
                <span style={{ width: `${Math.max(progressPct, 6)}%` }} />
              </span>
            ) : null}
          </span>
          <ChevronDown size={14} className="zz-rail__chev" aria-hidden="true" />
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

      {/* 5. 章节 / 文章列表区（工作室视图直接渲染；其余视图显示最近项目） */}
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
                      aria-current={sameTarget(item.target, selected?.target) ? "page" : undefined}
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

      {/* 6. 全局入口（作品内视图已统合至中栏顶条） */}
      <nav className="zz-rail__resources" aria-label={C.rail.resources}>
        <div className="zz-rail__section-head">{C.rail.resources}</div>
        {selected && !inStudio ? (
          <button
            type="button"
            className="zz-rail__nav-link"
            data-testid="view-writing"
            onClick={() => navTo("writing")}
          >
            <BookOpen size={14} aria-hidden="true" />
            <span className="zz-rail__nav-text">{C.topbar.viewWriting}</span>
          </button>
        ) : null}
        {workspace?.configured ? (
          <button
            type="button"
            className="zz-rail__nav-link"
            data-testid="view-warehouse"
            aria-current={view === "warehouse" ? "page" : undefined}
            onClick={() => navTo("warehouse")}
          >
            <Library size={14} aria-hidden="true" />
            <span className="zz-rail__nav-text">{C.topbar.viewWarehouse}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="zz-rail__nav-link"
          data-testid="view-hub"
          aria-current={view === "hub" ? "page" : undefined}
          onClick={() => navTo("hub")}
        >
          <FolderKanban size={14} aria-hidden="true" />
          <span className="zz-rail__nav-text">{C.topbar.viewHub}</span>
        </button>
      </nav>

      {/* 7. 底部：静默本地保存状态 */}
      <footer className="zz-rail__foot">
        <QuietFooter />
      </footer>
    </aside>
  );
}
