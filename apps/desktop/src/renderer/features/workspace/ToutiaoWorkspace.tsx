import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Empty, IconButton } from "@zhizhang/ui/primitives";
import {
  ArticleList,
  ArticleProgress,
  useToutiao,
  type ToutiaoAction,
} from "@zhizhang/workbench/client";
import type { Target } from "../../../shared/views";
import { canLeave, select, startCreate, trackEditor } from "../../state/controller";
import { baseName, desktopStore, joinPath, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { RAIL_LIST_SLOT_ID } from "../topbar/LeftRail";
import { ToutiaoDraftPanel } from "./ToutiaoDraftPanel";

const ToutiaoLedger = lazy(() =>
  import("./ToutiaoLedger").then((m) => ({ default: m.ToutiaoLedger })),
);

const set = desktopStore.set;

export function ToutiaoWorkspace({ target, readonly }: { target: Target; readonly: boolean }) {
  const root = useDesktop((s) => s.workspace?.roots.toutiao ?? "");
  const mainView = useDesktop((s) => s.view);
  const revision = useDesktop((s) => s.revisions.article);
  const draftRevision = useDesktop((s) => s.revisions.draft);
  const zenMode = useDesktop((s) => s.zenMode);
  const toutiao = useToutiao(root);
  const { state, rows, selected, dispatch, refresh } = toutiao;
  const articleId = baseName(target.path);

  useEffect(() => {
    if (state.selectedId !== articleId) dispatch({ type: "select", id: articleId });
  }, [articleId, state.selectedId, dispatch]);

  const firstRevision = useRef(true);
  useEffect(() => {
    if (firstRevision.current) {
      firstRevision.current = false;
      return;
    }
    void refresh();
  }, [revision, refresh]);

  useEffect(() => {
    const prev = desktopStore.get().focus;
    set({
      focus: {
        ...prev,
        article: articleId,
        title: selected?.title,
        source: "article",
        selection: undefined,
      },
    });
  }, [articleId, selected?.title]);

  useEffect(() => () => trackEditor(null), []);

  const open = (id: string) =>
    run(async () => {
      if (id === articleId) return set({ view: "writing" });
      if (!(await canLeave())) return;
      await select({ mode: "toutiao", path: joinPath(root, id) }, {}, false);
    });

  const routed = (action: ToutiaoAction) => {
    if (action.type === "select") open(action.id);
    else dispatch(action);
  };

  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setSlotEl(document.getElementById(RAIL_LIST_SLOT_ID));
  }, [zenMode, mainView]);

  const articleNav = (
    <nav className="zz-rail-chapters" aria-label={W.list.articleNav}>
      <header className="zz-nav-head">
        <h2>
          {C.topbar.articles}
          <span className="zz-nav-head__count">{rows.length}</span>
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
        <ArticleList state={state} rows={rows} dispatch={routed} />
      </div>
    </nav>
  );

  return (
    <div
      className="zz-workspace zz-workspace--toutiao"
      data-compare="off"
      data-zen={zenMode ? "on" : "off"}
    >
      {slotEl ? createPortal(articleNav, slotEl) : null}
      <section className="zz-workspace__center">
        {mainView === "board" ? (
          <div className="zz-center-scroll">
            <Suspense fallback={null}>
              <ToutiaoLedger
                rows={rows}
                readonly={readonly}
                onOpen={open}
                onCreate={() => startCreate("toutiao")}
              />
            </Suspense>
          </div>
        ) : selected ? (
          <ToutiaoDraftPanel
            articleDir={target.path}
            row={selected}
            readonly={readonly}
            revision={revision + draftRevision}
            busy={Boolean(state.busyAction)}
            progress={<ArticleProgress state={state} selected={selected} />}
            onTransition={(to) => run(() => toutiao.transitionArticle(target.path, to))}
            onDeliver={(title, body, expectedRevision) =>
              toutiao.deliverArticle(target.path, title, body, expectedRevision).catch(notifyError)
            }
          />
        ) : (
          <Empty title={W.toutiao.pick} description={W.toutiao.pickHint} />
        )}
      </section>
    </div>
  );
}
