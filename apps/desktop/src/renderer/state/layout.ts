/**
 * 外壳面板开合（空间预算）：目录、统一右栏伴写面板的开合统一从这里走。
 * 规则：Standard（≥1200px）允许目录、稿纸与伴写栏三栏共存；Compact（960–1199px）伴写栏覆盖抽屉；
 * Narrow（<960px）两侧独立面板，同一时间只展开一侧。
 */
import { BREAKPOINTS, isCompactViewport, isNarrowViewport, viewportWidth } from "./breakpoints";
import { desktopStore, type InspectorTab } from "./store";

const set = desktopStore.set;

export function openInspector(tab: InspectorTab): void {
  const cur = desktopStore.get();
  const closeShelf = cur.shelfOpen && isNarrowViewport();
  set({
    dockOpen: true,
    inspectorTab: tab,
    splitRefOpen: false,
    ...(tab === "preflight" || tab === "history" ? { companionTab: tab } : {}),
    ...(closeShelf ? { shelfOpen: false, shelfYielded: false } : {}),
  });
}

export function setDock(open: boolean): void {
  const cur = desktopStore.get();
  if (open === cur.dockOpen && !cur.splitRefOpen) return;
  if (open) {
    const closeShelf = cur.shelfOpen && isNarrowViewport();
    set({
      dockOpen: true,
      splitRefOpen: false,
      ...(closeShelf ? { shelfOpen: false, shelfYielded: false } : {}),
    });
    return;
  }
  set({ dockOpen: false, splitRefOpen: false });
}

export function toggleDock(): void {
  const cur = desktopStore.get();
  if (cur.dockOpen) {
    setDock(false);
    return;
  }
  openInspector("assistant");
}

export function setShelf(open: boolean): void {
  const cur = desktopStore.get();
  if (open === cur.shelfOpen) return;
  const closeDock = open && cur.dockOpen && isNarrowViewport();
  set({
    shelfOpen: open,
    shelfYielded: false,
    ...(closeDock ? { dockOpen: false, splitRefOpen: false } : {}),
  });
}

export function toggleShelf(): void {
  setShelf(!desktopStore.get().shelfOpen);
}

/**
 * 伴写资料/出稿/版本已并入统一右栏（StudioInspector）：
 * 打开时切至对应资料/出稿/版本标签并展开右栏，避免出现双侧屉并排挤占稿纸。
 */
export function setCompanionDrawer(open: boolean): void {
  if (!open) {
    setDock(false);
    return;
  }
  const cur = desktopStore.get();
  const targetTab: InspectorTab =
    cur.companionTab === "preflight"
      ? "preflight"
      : cur.companionTab === "history"
        ? "history"
        : "context";
  openInspector(targetTab);
}

/** 视口宽度变化时按新档位收敛面板（启动时也调用一次）。 */
export function syncPanelsToViewport(prevWidth: number | null, width = viewportWidth()): void {
  const cur = desktopStore.get();
  const enteredNarrow =
    width < BREAKPOINTS.compact && (prevWidth === null || prevWidth >= BREAKPOINTS.compact);
  if (enteredNarrow && (cur.dockOpen || cur.shelfOpen || cur.shelfYielded)) {
    set({
      ...(cur.dockOpen ? { dockOpen: false } : {}),
      ...(cur.shelfOpen ? { shelfOpen: false } : {}),
      ...(cur.shelfYielded ? { shelfYielded: false } : {}),
    });
    return;
  }
  const enteredCompact =
    isCompactViewport(width) && (prevWidth === null || !isCompactViewport(prevWidth));
  if (enteredCompact && cur.dockOpen) {
    set({ dockOpen: false });
  }
}

/** 在 App 根部挂一次：首帧收敛 + 监听 resize。 */
export function watchViewport(): () => void {
  let prev: number | null = null;
  const onResize = () => {
    const width = viewportWidth();
    syncPanelsToViewport(prev, width);
    prev = width;
  };
  onResize();
  window.addEventListener("resize", onResize);
  return () => window.removeEventListener("resize", onResize);
}
