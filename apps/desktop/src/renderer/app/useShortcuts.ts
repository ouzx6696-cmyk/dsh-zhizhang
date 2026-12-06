import { useEffect } from "react";
import { desktopStore } from "../state/store";
import { openDock, openSettings } from "../state/controller";
import { toggleDock, toggleShelf } from "../state/layout";

/** 全局快捷键：Ctrl+K 命令面板；Ctrl+B 切换书架；Ctrl+\ 专注模式；Ctrl+, 设置；Ctrl+1 展开创作搭档；Ctrl+Shift+. 切换创作搭档。 */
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
        if (!cur.selected || cur.route.kind === "hub" || cur.route.kind === "library") {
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
        toggleDock();
      } else if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        toggleShelf();
      } else if (event.key === "1" && !event.shiftKey) {
        event.preventDefault();
        openDock();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
