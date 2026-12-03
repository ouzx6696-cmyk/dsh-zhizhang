import React, { useId } from "react";
import { PanelRightClose } from "lucide-react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { IconButton, Tabs, tabPanelProps } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import type { Target } from "../../../shared/views";
import { AgentPanel } from "../agent/AgentPanel";
import { BiblePane } from "../workflow/BiblePane";
import { WorkflowPanel } from "../workflow/WorkflowPanel";
import { desktopStore, sameTarget, useDesktop, type DockTab } from "../../state/store";

const set = desktopStore.set;

function isDockTab(value: string): value is DockTab {
  return value === "assistant" || value === "pipeline" || value === "chapter";
}

function ChapterPane({ target }: { target: Target }) {
  const focus = useDesktop((s) => s.focus);
  const selected = useDesktop((s) => s.selected);
  const chapters = useDesktop((s) => s.chapters.length);
  return (
    <div className="zz-chapter-pane" data-testid="chapter-pane">
      <dl className="zz-facts">
        <div>
          <dt>{target.mode === "fanqie" ? C.dock.work : C.dock.article}</dt>
          <dd>{selected?.label}</dd>
        </div>
        {target.mode === "fanqie" ? (
          <div>
            <dt>{C.dock.chapter}</dt>
            <dd data-testid="chapter-pane-current">
              {focus.title || focus.chapter || C.dock.none}
            </dd>
          </div>
        ) : (
          <div>
            <dt>{C.fanqie.status}</dt>
            <dd>{statusLabel("toutiao", selected?.status)}</dd>
          </div>
        )}
      </dl>
      {target.mode === "fanqie" ? <BiblePane work={target.path} chapters={chapters} /> : null}
    </div>
  );
}

/**
 * 柔和纸面 C2 右栏（默认单卡，以「写作助手」对话为核心入口）：
 * 顶部轻量标签切换「写作助手 / 流水线 / 本章（设定集）」；流水线有运行中或待裁决任务时显示徽标。
 */
export function RightDock({ target }: { target: Target }) {
  const base = useId();
  const tab = useDesktop((s) => s.dockTab);
  const runs = useDesktop((s) => s.runs);
  const activeRun = runs.find((r) => sameTarget(r.target, target));

  const chapterLabel = target.mode === "toutiao" ? C.dock.articleTab : COPY["shell.tab.chapter"];
  const items = [
    { id: "assistant", label: COPY["shell.tab.assistant"] },
    {
      id: "pipeline",
      label: COPY["shell.tab.pipeline"],
      badge: activeRun ? (activeRun.state === "awaiting-author" ? "!" : "·") : undefined,
    },
    { id: "chapter", label: chapterLabel },
  ];
  return (
    <aside className="zz-dock" data-testid="right-dock" data-split="off" aria-label={C.dock.label}>
      <div className="zz-dock__tabs">
        <Tabs
          id={base}
          label={C.dock.label}
          items={items}
          value={tab}
          testId="dock-tab"
          onChange={(next) => {
            if (isDockTab(next)) set({ dockTab: next });
          }}
        />
        <div className="zz-dock__tools">
          <IconButton
            label={C.dock.close}
            size="xs"
            variant="ghost"
            icon={<PanelRightClose size={14} />}
            onClick={() => set({ dockOpen: false })}
          />
        </div>
      </div>
      <div {...tabPanelProps(base, "assistant", tab)} className="zz-dock__panel">
        <section className="zz-dock__card zz-dock__card--fill">
          <div className="zz-dock__card-body zz-dock__card-body--fill">
            <AgentPanel target={target} />
          </div>
        </section>
      </div>
      <div {...tabPanelProps(base, "pipeline", tab)} className="zz-dock__panel">
        {tab === "pipeline" ? (
          <section className="zz-dock__card zz-dock__card--fill">
            <div className="zz-dock__card-body">
              <WorkflowPanel key={target.path} target={target} />
            </div>
          </section>
        ) : null}
      </div>
      <div {...tabPanelProps(base, "chapter", tab)} className="zz-dock__panel">
        {tab === "chapter" ? (
          <section className="zz-dock__card zz-dock__card--fill">
            <div className="zz-dock__card-body">
              <ChapterPane target={target} />
            </div>
          </section>
        ) : null}
      </div>
    </aside>
  );
}
