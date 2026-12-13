import React, { useLayoutEffect, useRef, useState } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { PREF, readPref, writePref } from "../writing/prefs";

interface Bounds {
  min: number;
  max: number;
  initial: number;
}

const STEP = 16;
const constrain = (value: number, { min, max }: Bounds) =>
  Math.round(Math.min(max, Math.max(min, value)));

/**
 * 令牌声明像素默认值；可用空间由目录收展后的写作台决定。
 * 布局裁剪只影响展示，不把窄窗口或临时拖曳的宽度当作作者偏好。
 */
function useDockGeometry() {
  const dock = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [preference, setPreference] = useState<number | null>(() => {
    const saved = Number(readPref(PREF.dockWidth));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  });
  const [preview, setPreview] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = dock.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const css = getComputedStyle(el);
      const pixels = (key: string) => parseFloat(css.getPropertyValue(key));
      const min = pixels("--zz-dock-min");
      const available = el.clientWidth - pixels("--zz-manuscript-min");
      const max = Math.max(min, Math.min(pixels("--zz-dock-max"), available));
      const initial = pixels("--zz-dock-width");
      if (![min, max, initial].every(Number.isFinite)) return;
      setBounds((old) =>
        old?.min === min && old.max === max && old.initial === initial
          ? old
          : { min, max, initial },
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    const layout = new MutationObserver(measure);
    layout.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-layout"],
    });
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      layout.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const handle = bounds && {
    ...bounds,
    width: constrain(preview ?? preference ?? bounds.initial, bounds),
    onPreview: setPreview,
    onCommit: (value: number | null) => {
      const next = value == null ? null : constrain(value, bounds);
      setPreview(null);
      setPreference(next);
      writePref(PREF.dockWidth, next == null ? "" : String(next));
    },
  };
  return { dock, handle };
}

interface DockHandleProps extends Bounds {
  width: number;
  onPreview: (value: number | null) => void;
  onCommit: (value: number | null) => void;
}

function DockHandle({ min, max, width, onPreview, onCommit }: DockHandleProps) {
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const [active, setActive] = useState(false);

  function cancel() {
    drag.current = null;
    onPreview(null);
    setActive(false);
  }

  return (
    <div
      className="zz-dock-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={C.dock.resize}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      data-active={active}
      data-testid="dock-resize"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, width };
        setActive(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id === event.pointerId) onPreview(start.width + start.x - event.clientX);
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        cancel();
        if (start.x !== event.clientX) onCommit(start.width + start.x - event.clientX);
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
      onDoubleClick={() => onCommit(null)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onCommit(width + STEP);
        else if (event.key === "ArrowRight") onCommit(width - STEP);
        else if (event.key === "Home") onCommit(max);
        else if (event.key === "End") onCommit(min);
        else if (event.key === "Enter") onCommit(null);
        else return;
        event.preventDefault();
      }}
    />
  );
}

/** 拖动仅更新此列，保持编辑器和会话树的 React 元素不变。 */
export function StudioDock({ children }: { children: React.ReactNode }) {
  const { dock, handle } = useDockGeometry();
  const style = handle ? { "--zz-dock-effective": `${handle.width}px` } : undefined;
  return (
    <div className="zz-studio__dock" ref={dock} style={style}>
      {handle ? <DockHandle {...handle} /> : null}
      {children}
    </div>
  );
}
