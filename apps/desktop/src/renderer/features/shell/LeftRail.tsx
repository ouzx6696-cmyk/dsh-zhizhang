import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Plus, SlidersHorizontal } from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { IconButton, Menu } from "@zhizhang/ui/primitives";
import { canLeave, navigate, select, startCreate } from "../../state/controller";
import { baseName, desktopStore, joinPath, sameTarget, useDesktopShallow } from "../../state/store";
import { run } from "../../format";
import { WritingProfileDialog } from "../workspace/WritingProfileDialog";
import { ArticleList, ChapterList } from "../writing/RailLists";
import { CenterBar } from "./CenterBar";
import { QuietFooter, targetMenu } from "./LeftRailParts";

const set = desktopStore.set;

/**
 * 静墨书案 6.0 外壳导航：
 * 顶行渲染全宽统一顶栏 CenterBar（已折叠原 56px 图标轨）；
 * 左侧渲染 232px 纯净目录（书名与切换 + 章节/文章列表 + 常驻「本书写法」入口 + 静默保存底栏）。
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
    shelfOpen,
    writingProfileOpen,
    activeChapterDoc,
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
    shelfOpen: s.shelfOpen,
    writingProfileOpen: s.writingProfileOpen,
    activeChapterDoc: s.activeChapterDoc,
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

  useEffect(() => {
    document.title = awaiting ? `${C.topbar.awaitingPrefix}${COPY["app.name"]}` : COPY["app.name"];
  }, [awaiting]);

  const chaptersTotal = selected?.chapterCount;
  const chaptersFinal = selected?.finalCount;

  return (
    <>
      <CenterBar item={inStudio ? selected : null} />
      {shelfOpen ? (
        <aside className="zz-rail" data-testid="left-rail" aria-label={C.topbar.views}>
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
                {selected ? (
                  <span className="zz-rail__work-sub">
                    {selected.kind === "work"
                      ? `${C.rail.modeFanqie} · ${chaptersTotal === undefined || chaptersFinal === undefined ? C.hub.statsUnavailable : C.hub.chaptersCount(chaptersTotal, chaptersFinal)}`
                      : selected.qaScore !== undefined
                        ? `${C.rail.modeToutiao} · ${C.hub.qaBadge(selected.qaScore)}`
                        : selected.genre || C.topbar.articles}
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
                      key={selected?.target.path}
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
                                ? item.chapterCount === undefined
                                  ? C.hub.statsUnavailable
                                  : C.fanqie.boardChapters(item.chapterCount)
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
              {inStudio && mode === "fanqie" ? (
                <button
                  type="button"
                  className="zz-rail__profile-btn"
                  data-testid="nav-writing-profile"
                  onClick={() => set({ writingProfileOpen: true })}
                >
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  <span>{C.outlineBoard.writing.title}</span>
                </button>
              ) : null}
              <QuietFooter />
            </footer>
          </div>
        </aside>
      ) : null}
      {writingProfileOpen && selected && selected.target.mode === "fanqie" ? (
        <WritingProfileDialog
          workPath={selected.target.path}
          workTitle={selected.label}
          initial={
            activeChapterDoc?.workPath === selected.target.path
              ? activeChapterDoc.writing
              : undefined
          }
          readonly={readonly}
          onClose={() => set({ writingProfileOpen: false })}
        />
      ) : null}
    </>
  );
}
