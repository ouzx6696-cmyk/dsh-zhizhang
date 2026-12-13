import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Skeleton } from "@zhizhang/ui/primitives";
import type { TargetItem } from "../../../shared/views";
import { setDock } from "../../state/layout";
import { isCompactViewport, useDesktop } from "../../state/store";
import { CenterBar } from "../shell/CenterBar";
import { PREF, readPref, writePref } from "../writing/prefs";
import { StudioInspector } from "./StudioInspector";

const FanqieWorkspace = lazy(() =>
  import("./FanqieWorkspace").then((m) => ({ default: m.FanqieWorkspace })),
);
const ToutiaoWorkspace = lazy(() =>
  import("./ToutiaoWorkspace").then((m) => ({ default: m.ToutiaoWorkspace })),
);

const DOCK_MIN = 304;
const DOCK_MAX = 560;
const DOCK_DEFAULT = 328;
const DOCK_STEP = 16;

function clampDock(value: number): number {
  return Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, value)));
}

/** 统一右栏伴写面板宽度：默认跟随令牌，拖左缘或方向键调整后记在本机偏好里。 */
function useDockWidth(): [number, boolean, (next: number) => void, () => void] {
  const [custom, setCustom] = useState<number | null>(() => {
    const saved = Number(readPref(PREF.dockWidth));
    return Number.isFinite(saved) && saved > 0 ? clampDock(saved) : null;
  });
  const update = useCallback((next: number) => setCustom(clampDock(next)), []);
  const reset = useCallback(() => setCustom(null), []);
  useEffect(() => {
    const timer = setTimeout(() => writePref(PREF.dockWidth, custom ? String(custom) : ""), 200);
    return () => clearTimeout(timer);
  }, [custom]);
  return [custom ?? DOCK_DEFAULT, custom !== null, update, reset];
}

function DockHandle({
  width,
  onResize,
  onReset,
}: {
  width: number;
  onResize: (next: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  return (
    <div
      className="zz-dock-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={C.dock.resize}
      aria-valuemin={DOCK_MIN}
      aria-valuemax={DOCK_MAX}
      aria-valuenow={width}
      tabIndex={0}
      data-active={active}
      data-testid="dock-resize"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width };
        setActive(true);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        onResize(drag.current.width + (drag.current.x - event.clientX));
      }}
      onPointerUp={() => {
        drag.current = null;
        setActive(false);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setActive(false);
      }}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onResize(width + DOCK_STEP);
        else if (event.key === "ArrowRight") onResize(width - DOCK_STEP);
        else if (event.key === "Home") onResize(DOCK_MAX);
        else if (event.key === "End") onResize(DOCK_MIN);
        else return;
        event.preventDefault();
      }}
    />
  );
}

function WorkspaceFallback() {
  return (
    <div className="zz-workspace-fallback" aria-busy="true">
      <Skeleton lines={8} />
    </div>
  );
}

/** 静墨书案 6.0 写作台（扁平三区：中央稿纸 + 统一右侧伴写栏，1200px 以下自动抽屉化）。 */
export function Studio({ item }: { item: TargetItem }) {
  const dockOpen = useDesktop((state) => state.dockOpen);
  const zenMode = useDesktop((state) => state.zenMode);
  const readonly = useDesktop((state) => Boolean(state.workspace?.readonly));
  const [width, hasCustomWidth, setWidth, resetWidth] = useDockWidth();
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

  const style = hasCustomWidth ? { "--zz-dock-width": `${width}px` } : undefined;
  return (
    <div
      className="zz-studio"
      data-dock={showDock ? "open" : "closed"}
      data-zen={zenMode ? "on" : "off"}
      style={style}
    >
      <main className="zz-studio__main" data-testid="workspace" data-mode={item.target.mode}>
        {zenMode ? <CenterBar item={item} /> : null}
        <div className="zz-studio__body">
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
          <div className="zz-studio__dock">
            <DockHandle width={width} onResize={setWidth} onReset={resetWidth} />
            <StudioInspector item={item} readonly={readonly} />
          </div>
        </>
      ) : null}
    </div>
  );
}
