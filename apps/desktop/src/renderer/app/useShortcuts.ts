import { useEffect } from "react";
import { desktopStore } from "../state/store";
import { openDock, openSettings } from "../state/controller";

/** 全局快捷键：Ctrl+K 命令面板；Ctrl+\ 专注模式；Ctrl+, 设置；Ctrl+1 展开指挥舱；Ctrl+Shift+. 切换指挥舱。 */
export function isImeEvent(event: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return native.isComposing || event.key === "Process" || event.keyCode === 229;
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeEvent(event)) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const paletteOpen = desktopStore.get().paletteOpen;
      if (key === "k" && !event.shiftKey) {
        if (
          !paletteOpen &&
          document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
        ) {
          return;
        }
        event.preventDefault();
        desktopStore.set((state) => ({ paletteOpen: !state.paletteOpen }));
        return;
      }
      if (paletteOpen) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if (event.key === "\\" && !event.shiftKey) {
        const cur = desktopStore.get();
        if (!cur.selected || cur.view === "hub" || cur.view === "warehouse") {
          if (cur.zenMode) desktopStore.set({ zenMode: false });
          return;
        }
        event.preventDefault();
        desktopStore.set((state) => ({ zenMode: !state.zenMode }));
      } else if (event.key === "," && !event.shiftKey) {
        event.preventDefault();
        openSettings();
      } else if (
        event.shiftKey &&
        (event.code === "Period" || event.key === "." || event.key === ">")
      ) {
        event.preventDefault();
        desktopStore.set((state) => ({ dockOpen: !state.dockOpen }));
      } else if (event.key === "1" && !event.shiftKey) {
        event.preventDefault();
        openDock();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
