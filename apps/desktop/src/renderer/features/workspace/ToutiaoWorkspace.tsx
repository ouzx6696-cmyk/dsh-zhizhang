import React, { Suspense, lazy, useEffect, useRef } from "react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Empty } from "@zhizhang/ui/primitives";
import type { Target } from "../../../shared/views";
import { canLeave, select, startCreate, trackEditor } from "../../state/controller";
import { baseName, desktopStore, joinPath, useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { ArticleProgress } from "../writing/RailLists";
import { useToutiao } from "../writing/useToutiao";
import { ToutiaoDraftPanel } from "./ToutiaoDraftPanel";

const ToutiaoLedger = lazy(() =>
  import("./ToutiaoLedger").then((m) => ({ default: m.ToutiaoLedger })),
);

const set = desktopStore.set;

export function ToutiaoWorkspace({ target, readonly }: { target: Target; readonly: boolean }) {
  const root = useDesktop((s) => s.workspace?.roots.toutiao ?? "");
  const routeKind = useDesktop((s) => s.route.kind);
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
    set({
      articles: rows,
      articlesLoading: state.phase === "boot" && state.loading,
      articlesError: state.error,
    });
  }, [rows, state.phase, state.loading, state.error]);

  useEffect(() => {
    const prev = desktopStore.get().focus;
    if (
      prev.article === articleId &&
      prev.title === selected?.title &&
      prev.source === "article" &&
      prev.selection === undefined
    ) {
      return;
    }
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
      if (id === articleId) return set({ route: { kind: "writing" } });
      if (!(await canLeave())) return;
      await select({ mode: "toutiao", path: joinPath(root, id) }, {}, false);
    });

  return (
    <div
      className="zz-workspace zz-workspace--toutiao"
      data-compare="off"
      data-zen={zenMode ? "on" : "off"}
    >
      <section className="zz-workspace__center">
        {routeKind === "board" ? (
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
            progress={
              <ArticleProgress selected={selected} lastDeliveryPath={state.lastDeliveryPath} />
            }
            onTransition={(to, revision) =>
              run(() => toutiao.transitionArticle(target.path, to, revision))
            }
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
