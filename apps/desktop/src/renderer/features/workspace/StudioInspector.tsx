import { moveTabFocus } from "../../state/tab-navigation";
import React, { Suspense, lazy } from "react";
import { BookOpen, PanelRightClose } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, IconButton, Skeleton } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import type { TargetItem } from "../../../shared/views";
import { run } from "../../format";
import { navigate } from "../../state/controller";
import { openInspector, setDock } from "../../state/layout";
import { baseName, desktopStore, useDesktopShallow, type InspectorTab } from "../../state/store";
import { AgentPanel } from "../agent/AgentPanel";

const CompanionDrawer = lazy(() =>
  import("./CompanionDrawer").then((m) => ({ default: m.CompanionDrawer })),
);
const ToutiaoSplitReference = lazy(() =>
  import("./SplitReferencePane").then((m) => ({ default: m.ToutiaoSplitReference })),
);

const INSPECTOR_TABS: readonly { id: InspectorTab; label: string; testId: string }[] = [
  { id: "assistant", label: C.dock.tabAssistant, testId: "inspector-tab-assistant" },
  { id: "context", label: C.dock.tabContext, testId: "inspector-tab-context" },
  { id: "preflight", label: C.dock.tabPreflight, testId: "companion-tab-preflight" },
  { id: "history", label: C.dock.tabHistory, testId: "inspector-tab-history" },
];

/**
 * 静墨书案统一右侧伴写栏：
 * 提供「助手 / 资料 / 出稿 / 版本」四标签切换。
 */
export function StudioInspector({ item, readonly }: { item: TargetItem; readonly: boolean }) {
  const { inspectorTab, chapterTrack1, activeChapterDoc, articles, focusTitle, focusChapter } =
    useDesktopShallow((s) => ({
      inspectorTab: s.inspectorTab,
      chapterTrack1: s.chapterTrack1,
      activeChapterDoc: s.activeChapterDoc,
      articles: s.articles,
      focusTitle: s.focus.title ?? "",
      focusChapter: s.focus.chapter ?? "",
    }));

  const isFanqie = item.target.mode === "fanqie";
  const matchedChapter =
    isFanqie && activeChapterDoc && activeChapterDoc.workPath === item.target.path
      ? activeChapterDoc
      : null;
  const activeChapterId = matchedChapter?.chapterId || focusChapter;
  const hasTrack1Alert = Boolean(
    isFanqie &&
    chapterTrack1 &&
    chapterTrack1.chapterId === activeChapterId &&
    chapterTrack1.count > 0,
  );

  const toutiaoId = !isFanqie ? baseName(item.target.path) : "";
  const toutiaoRow = !isFanqie ? (articles.find((a) => a.id === toutiaoId) ?? null) : null;
  const toutiaoTitle = focusTitle || toutiaoRow?.title || "";

  const handleRestored = async () => {
    desktopStore.set((s) => ({
      revisions: {
        ...s.revisions,
        chapter: s.revisions.chapter + 1,
        rows: s.revisions.rows + 1,
      },
    }));
  };

  return (
    <aside className="zz-dock zz-inspector" data-testid="right-dock" aria-label={C.dock.label}>
      <header className="zz-inspector__head">
        <div
          className="zz-inspector__tabs"
          role="tablist"
          onKeyDown={moveTabFocus}
          aria-label={C.dock.label}
        >
          {INSPECTOR_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-testid={tab.testId}
              aria-selected={inspectorTab === tab.id}
              tabIndex={inspectorTab === tab.id ? 0 : -1}
              aria-controls="zz-inspector-panel"
              className="zz-inspector__tab"
              onClick={() => openInspector(tab.id)}
            >
              <span>{tab.label}</span>
              {tab.id === "preflight" && hasTrack1Alert ? (
                <span
                  className="zz-companion__alert-dot"
                  data-testid="companion-preflight-dot"
                  aria-hidden="true"
                />
              ) : null}
            </button>
          ))}
        </div>
        <IconButton
          label={C.dock.close}
          size="xs"
          variant="ghost"
          data-testid="dock-close"
          icon={<PanelRightClose size={14} />}
          onClick={() => setDock(false)}
        />
      </header>

      <div
        className="zz-inspector__body"
        id="zz-inspector-panel"
        role="tabpanel"
        aria-label={INSPECTOR_TABS.find((t) => t.id === inspectorTab)?.label}
        tabIndex={0}
      >
        {inspectorTab === "assistant" ? (
          <AgentPanel target={item.target} />
        ) : isFanqie ? (
          matchedChapter ? (
            <Suspense
              fallback={
                <div className="zz-inspector__pad">
                  <Skeleton lines={6} />
                </div>
              }
            >
              <CompanionDrawer
                embedded
                section={inspectorTab}
                pace={matchedChapter.pace}
                writing={matchedChapter.writing}
                workPath={item.target.path}
                chapterId={matchedChapter.chapterId}
                chapterPosition={matchedChapter.position}
                chapterTitle={matchedChapter.title}
                chapterBody={matchedChapter.body}
                chapterRevision={matchedChapter.revision}
                readonly={readonly}
                onRestored={handleRestored}
              />
            </Suspense>
          ) : (
            <aside
              className="zz-split-ref zz-companion zz-companion--embedded"
              data-testid="split-reference-fanqie"
              aria-label={C.companion.title}
            >
              <div className="zz-inspector__pad">
                <p className="zz-muted">{C.dock.emptyChapter}</p>
              </div>
            </aside>
          )
        ) : inspectorTab === "context" ? (
          toutiaoRow ? (
            <Suspense
              fallback={
                <div className="zz-inspector__pad">
                  <Skeleton lines={5} />
                </div>
              }
            >
              <ToutiaoSplitReference
                embedded
                articleDir={item.target.path}
                row={toutiaoRow}
                draftTitle={toutiaoTitle}
                readonly={readonly}
              />
            </Suspense>
          ) : (
            <div className="zz-inspector__pad">
              <p className="zz-muted">{C.split.toutiaoTitle}</p>
            </div>
          )
        ) : inspectorTab === "preflight" ? (
          <div className="zz-inspector__pad zz-stack">
            <h3 className="zz-inspector__sec-title">{C.dock.toutiaoPreflightTitle}</h3>
            {toutiaoRow ? (
              <dl className="zz-kv">
                <div>
                  <dt>{C.split.statusLabel}</dt>
                  <dd>{statusLabel("toutiao", toutiaoRow.status)}</dd>
                </div>
                <div>
                  <dt>{C.split.qaLabel}</dt>
                  <dd className="zz-tabular">{toutiaoRow.qaScore ?? "—"}</dd>
                </div>
                <div>
                  <dt>{C.split.genreLabel}</dt>
                  <dd>{toutiaoRow.genre || "—"}</dd>
                </div>
              </dl>
            ) : null}
            {toutiaoTitle ? (
              <p className="zz-muted zz-tabular">{C.dock.toutiaoTitleLimit(toutiaoTitle.length)}</p>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(() => navigate({ kind: "board" }))}
            >
              <BookOpen size={13} aria-hidden="true" />
              {C.dock.toutiaoOpenLedger}
            </Button>
          </div>
        ) : (
          <div className="zz-inspector__pad zz-stack">
            <p className="zz-muted">{C.dock.toutiaoHistoryHint}</p>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(() => navigate({ kind: "board" }))}
            >
              <BookOpen size={13} aria-hidden="true" />
              {C.dock.toutiaoOpenLedger}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
