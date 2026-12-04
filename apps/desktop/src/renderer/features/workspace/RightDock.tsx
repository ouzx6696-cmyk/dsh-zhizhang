import React from "react";
import { PanelRightClose } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { IconButton } from "@zhizhang/ui/primitives";
import type { Target } from "../../../shared/views";
import { AgentPanel } from "../agent/AgentPanel";
import { desktopStore } from "../../state/store";

const set = desktopStore.set;

/**
 * 极简纸面 3.0 统一右栏（Agent 指挥舱）：
 * 移除旧版“流水线 / 本章”多标签页，全部创作流统一通过 Lead Agent + Skill + 子代理对话驱动。
 */
export function RightDock({ target }: { target: Target }) {
  return (
    <aside className="zz-dock" data-testid="right-dock" aria-label={C.dock.label}>
      <section className="zz-dock__card zz-dock__card--fill">
        <div className="zz-dock__card-body zz-dock__card-body--fill">
          <AgentPanel
            target={target}
            closeButton={
              <IconButton
                label={C.dock.close}
                size="xs"
                variant="ghost"
                data-testid="dock-close"
                icon={<PanelRightClose size={14} />}
                onClick={() => set({ dockOpen: false })}
              />
            }
          />
        </div>
      </section>
    </aside>
  );
}
