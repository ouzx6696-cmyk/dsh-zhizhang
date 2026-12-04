import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Skeleton } from "@zhizhang/ui/primitives";
import { PREF, readPref, writePref } from "@zhizhang/workbench/client";
import type { TargetItem } from "../../../shared/views";
import { useDesktop } from "../../state/store";
import { CenterBar } from "../topbar/CenterBar";
import { RightDock } from "./RightDock";

const FanqieWorkspace = lazy(() =>
  import("./FanqieWorkspace").then((m) => ({ default: m.FanqieWorkspace })),
);
const ToutiaoWorkspace = lazy(() =>
  import("./ToutiaoWorkspace").then((m) => ({ default: m.ToutiaoWorkspace })),
);

const DOCK_MIN = 320;
const DOCK_MAX = 560;
const DOCK_DEFAULT = 380;
const DOCK_STEP = 16;

function clampDock(value: number): number {
  return Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, value)));
}

/** 右栏指挥舱宽度：默认 380px，拖左缘或用方向键调整，记在本机偏好里。 */
function useDockWidth(): [number, (next: number) => void] {
  const [width, setWidth] = useState(() => {
    const saved = Number(readPref(PREF.dockWidth));
    return Number.isFinite(saved) && saved > 0 ? clampDock(saved) : DOCK_DEFAULT;
  });
  const update = useCallback((next: number) => setWidth(clampDock(next)), []);
  useEffect(() => {
    const timer = setTimeout(() => writePref(PREF.dockWidth, String(width)), 200);
    return () => clearTimeout(timer);
  }, [width]);
  return [width, update];
}

function DockHandle({ width, onResize }: { width: number; onResize: (next: number) => void }) {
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
      onDoubleClick={() => onResize(DOCK_DEFAULT)}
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

/** 极简纸面 3.0 写作台（中栏纯净稿纸画布 + 380px 右栏 Agent 指挥舱）。 */
export function Studio({ item }: { item: TargetItem }) {
  const dockOpen = useDesktop((state) => state.dockOpen);
  const zenMode = useDesktop((state) => state.zenMode);
  const readonly = useDesktop((state) => Boolean(state.workspace?.readonly));
  const [width, setWidth] = useDockWidth();
  const showDock = dockOpen && !zenMode;
  const style = { "--zz-dock-width": `${width}px` } as React.CSSProperties;
  return (
    <div
      className="zz-studio"
      data-dock={showDock ? "open" : "closed"}
      data-zen={zenMode ? "on" : "off"}
      style={style}
    >
      <main className="zz-studio__main" data-testid="workspace" data-mode={item.target.mode}>
        <CenterBar item={item} />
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
        <div className="zz-studio__dock">
          <DockHandle width={width} onResize={setWidth} />
          <RightDock target={item.target} />
        </div>
      ) : null}
    </div>
  );
}
