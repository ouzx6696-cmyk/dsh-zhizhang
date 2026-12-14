import { Cable, SlidersHorizontal, Palette, FolderOpen, Info } from "lucide-react";
import React, { useId, useSyncExternalStore } from "react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Dialog, Tabs, tabPanelProps } from "@zhizhang/ui/primitives";
import { desktopStore, useDesktop, type SettingsTab } from "../../state/store";
import { AboutTab } from "./AboutTab";
import { AppearanceTab } from "./AppearanceTab";
import { EngineTab } from "./EngineTab";
import { ModelsTab } from "./ModelsTab";
import { WorkspaceTab } from "./WorkspaceTab";

const ICONS = {
  models: Cable,
  engine: SlidersHorizontal,
  appearance: Palette,
  workspace: FolderOpen,
  about: Info,
};
const TABS: SettingsTab[] = ["models", "engine", "appearance", "workspace", "about"];

function isSettingsTab(value: string): value is SettingsTab {
  return TABS.some((tab) => tab === value);
}

const compactTabs = "(max-width: 959px)";

function subscribeToWidth(notify: () => void) {
  const query = window.matchMedia(compactTabs);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

export function SettingsDialog() {
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(compactTabs).matches,
  );
  const base = useId();
  const tab = useDesktop((s) => s.settingsTab);
  const settings = useDesktop((s) => s.settings);
  const close = () => desktopStore.set({ settingsOpen: false });
  if (!settings) return null;
  return (
    <Dialog
      title={COPY["settings.title"]}
      closeLabel={COPY.close}
      size="lg"
      testId="settings-dialog"
      className="zz-settings"
      onClose={close}
    >
      <div className="zz-settings__body">
        <Tabs
          id={base}
          label={COPY["settings.title"]}
          orientation={compact ? "horizontal" : "vertical"}
          testId="settings-tab"
          items={TABS.map((id) => {
            const Icon = ICONS[id];
            return {
              id,
              label: (
                <>
                  {!compact && <Icon aria-hidden="true" size={16} />}
                  {C.settings.tabs[id]}
                </>
              ),
            };
          })}
          value={tab}
          onChange={(next) => {
            if (isSettingsTab(next)) desktopStore.set({ settingsTab: next });
          }}
        />
        <div {...tabPanelProps(base, tab, tab)} className="zz-settings__panel">
          {tab === "models" ? <ModelsTab settings={settings} /> : null}
          {tab === "engine" ? <EngineTab settings={settings} /> : null}
          {tab === "appearance" ? <AppearanceTab settings={settings} /> : null}
          {tab === "workspace" ? <WorkspaceTab /> : null}
          {tab === "about" ? <AboutTab /> : null}
        </div>
      </div>
    </Dialog>
  );
}
