/**
 * 外壳面板开合（空间预算）：书架、Agent 栏、伴写侧屉的开合统一从这里走。
 * 规则：Standard 档书架与 Agent 栏互斥；书架为 Agent 栏让位后，Agent 栏关闭时自动恢复。
 */
import { BREAKPOINTS, isCompactViewport, isPanelExclusive, viewportWidth } from "./breakpoints";
import { desktopStore } from "./store";

const set = desktopStore.set;

export function setDock(open: boolean): void {
  const cur = desktopStore.get();
  if (open === cur.dockOpen) return;
  if (open) {
    const yieldShelf = cur.shelfOpen && isPanelExclusive();
    set({ dockOpen: true, ...(yieldShelf ? { shelfOpen: false, shelfYielded: true } : {}) });
    return;
  }
  set({
    dockOpen: false,
    ...(cur.shelfYielded ? { shelfOpen: true, shelfYielded: false } : {}),
  });
}

export function toggleDock(): void {
  setDock(!desktopStore.get().dockOpen);
}

export function setShelf(open: boolean): void {
  const cur = desktopStore.get();
  if (open === cur.shelfOpen) return;
  const closeDock = open && cur.dockOpen && isPanelExclusive();
  set({ shelfOpen: open, shelfYielded: false, ...(closeDock ? { dockOpen: false } : {}) });
}

export function toggleShelf(): void {
  setShelf(!desktopStore.get().shelfOpen);
}

/**
 * 伴写侧屉开在稿纸内侧；Wide 以下打开时让 Agent 栏收起，保证稿纸可读宽度。
 * 这里直接收起 Agent 栏而不走 setDock：不恢复让位的书架，否则稿纸又被挤窄。
 */
export function setCompanionDrawer(open: boolean): void {
  const cur = desktopStore.get();
  const closeDock = open && cur.dockOpen && viewportWidth() < BREAKPOINTS.wide;
  set({ splitRefOpen: open, ...(closeDock ? { dockOpen: false } : {}) });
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
    return;
  }
  if (isPanelExclusive(width) && cur.dockOpen && cur.shelfOpen) {
    set({ shelfOpen: false, shelfYielded: true });
    return;
  }
  if (!isPanelExclusive(width) && !isCompactViewport(width) && cur.shelfYielded && !cur.shelfOpen) {
    set({ shelfOpen: true, shelfYielded: false });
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
