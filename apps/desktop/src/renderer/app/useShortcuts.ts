import { useEffect } from "react";
import { desktopStore } from "../state/store";
import { openDock, openSettings } from "../state/controller";

/** 全局快捷键：Ctrl+K 命令面板；Ctrl+\ 专注模式；Ctrl+, 设置；Ctrl+1/2/3 右栏；Ctrl+Shift+. 收起右栏。 */
export function isImeEvent(event: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = "nativeEvent" in event ? event.nativeEvent : event;
  return native.isComposing || event.key === "Process" || event.keyCode === 229;
}

export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeEvent(event)) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (document.querySelector("dialog[open]")) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        desktopStore.set((state) => ({ paletteOpen: !state.paletteOpen }));
        return;
      }
      if (desktopStore.get().paletteOpen) return;
      const tabs = { "1": "assistant", "2": "pipeline", "3": "chapter" } as const;
      if (event.key === "\\") {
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
      } else if (event.key === "1" || event.key === "2" || event.key === "3") {
        event.preventDefault();
        openDock(tabs[event.key]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
