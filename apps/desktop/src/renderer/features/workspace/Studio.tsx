import React, { Suspense, lazy, useEffect } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Skeleton } from "@zhizhang/ui/primitives";
import type { TargetItem } from "../../../shared/views";
import { setDock } from "../../state/layout";
import { isCompactViewport, useDesktop } from "../../state/store";
import { CenterBar } from "../shell/CenterBar";
import { StudioDock } from "./DockHandle";
import { StudioInspector } from "./StudioInspector";

const FanqieWorkspace = lazy(() =>
  import("./FanqieWorkspace").then((m) => ({ default: m.FanqieWorkspace })),
);
const ToutiaoWorkspace = lazy(() =>
  import("./ToutiaoWorkspace").then((m) => ({ default: m.ToutiaoWorkspace })),
);

function WorkspaceFallback() {
  return (
    <div className="zz-workspace-fallback" aria-busy="true">
      <Skeleton lines={8} />
    </div>
  );
}

/** 静墨书案写作台（扁平三区：中央稿纸 + 统一右侧伴写栏，1200px 以下自动抽屉化）。 */
export function Studio({ item }: { item: TargetItem }) {
  const dockOpen = useDesktop((state) => state.dockOpen);
  const zenMode = useDesktop((state) => state.zenMode);
  const readonly = useDesktop((state) => Boolean(state.workspace?.readonly));
  const showDock = dockOpen && !zenMode;

  useEffect(() => {
    if (!showDock) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isCompactViewport()) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      setDock(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showDock]);

  return (
    <div
      className="zz-studio"
      data-dock={showDock ? "open" : "closed"}
      data-zen={zenMode ? "on" : "off"}
    >
      <main className="zz-studio__main" data-testid="workspace" data-mode={item.target.mode}>
        {zenMode ? <CenterBar item={item} /> : null}
        <div
          className="zz-studio__body"
          id="zz-studio-view"
          role="tabpanel"
          aria-label={C.topbar.views}
        >
          <Suspense fallback={<WorkspaceFallback />}>
            {item.target.mode === "fanqie" ? (
              <FanqieWorkspace target={item.target} readonly={readonly} />
            ) : (
              <ToutiaoWorkspace target={item.target} readonly={readonly} />
            )}
          </Suspense>
        </div>
      </main>
      {showDock ? (
        <>
          <div className="zz-dock-backdrop" aria-hidden="true" onClick={() => setDock(false)} />
          <StudioDock>
            <StudioInspector item={item} readonly={readonly} />
          </StudioDock>
        </>
      ) : null}
    </div>
  );
}
