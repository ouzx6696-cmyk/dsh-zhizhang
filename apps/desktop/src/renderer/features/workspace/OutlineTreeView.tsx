import React from "react";
import { ChevronDown, ChevronRight, Edit3, FilePlus2, Plus, Sparkles } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, StatusChip } from "@zhizhang/ui/primitives";
import { statusChipTone, statusLabel } from "@zhizhang/ui/status";
import type { ChapterOutlineItem, WorkPlanView } from "@zhizhang/fanqie";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import type { OutlineEditTarget } from "./OutlineEditDialog";

const C = DESKTOP_COPY;

export function outlinesForAct(
  outlines: readonly ChapterOutlineItem[],
  volume: number,
  act: { id: string; startChapter: number; endChapter: number },
): ChapterOutlineItem[] {
  return outlines.filter(
    (item) =>
      item.actId === act.id ||
      (!item.actId &&
        (item.volume === undefined || item.volume === volume) &&
        item.position >= act.startChapter &&
        item.position <= act.endChapter),
  );
}

export function OutlineTreeView({
  volumes,
  outlines,
  unassignedOutlines,
  chapters,
  chapterByPos,
  collapsed,
  readonly,
  busy,
  onToggle,
  onEdit,
  onOpenChapter,
  onCreateFromOutline,
  onRollAct,
}: {
  volumes: WorkPlanView["volumes"];
  outlines: readonly ChapterOutlineItem[];
  unassignedOutlines: readonly ChapterOutlineItem[];
  chapters: readonly ChapterRowView[];
  chapterByPos: ReadonlyMap<number, ChapterRowView>;
  collapsed: Readonly<Record<string, boolean>>;
  readonly: boolean;
  busy: string;
  onToggle: (key: string) => void;
  onEdit: (target: OutlineEditTarget) => void;
  onOpenChapter: (id: string) => void;
  onCreateFromOutline: (position: number) => void;
  onRollAct: (volume: number, actId?: string) => void;
}) {
  const renderChapterCard = (item: ChapterOutlineItem) => {
    const existing = chapterByPos.get(item.position);
    return (
      <div
        key={item.position}
        className="zz-outline-ch"
        data-testid="outline-chapter-row"
        data-position={item.position}
      >
        <div className="zz-outline-ch__main">
          <div className="zz-outline-ch__head">
            <span className="zz-outline-ch__pos zz-tabular">
              {C.outlineBoard.chapterTag(item.position)}
            </span>
            <strong className="zz-outline-ch__title">{item.title}</strong>
            {existing ? (
              <StatusChip
                tone={statusChipTone("fanqie", existing.status)}
                label={statusLabel("fanqie", existing.status)}
              />
            ) : null}
          </div>
          <p className="zz-outline-ch__synopsis">{item.synopsis}</p>
          <div className="zz-outline-ch__meta">
            <span>
              <em>{C.outlineBoard.conflictLabel}</em> {item.conflict}
            </span>
            <span>
              <em>{C.outlineBoard.hookLabel}</em> {item.hook}
            </span>
            {item.emotionBeat ? (
              <span>
                <em>{C.outlineBoard.emotionLabel}</em> {item.emotionBeat}
              </span>
            ) : null}
          </div>
        </div>
        <div className="zz-outline-ch__actions">
          {existing ? (
            <Button size="sm" variant="ghost" onClick={() => onOpenChapter(existing.id)}>
              {C.outlineBoard.openChapter}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={readonly}
              loading={busy === `create-${item.position}`}
              data-testid={`create-from-outline-${item.position}`}
              onClick={() => onCreateFromOutline(item.position)}
            >
              <FilePlus2 size={13} aria-hidden="true" />
              {C.outlineBoard.createAndWrite}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={readonly}
            onClick={() => onEdit({ kind: "chapter", value: item, isNew: false })}
          >
            <Edit3 size={13} aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="zz-outline-tree" data-testid="outline-tree">
      {volumes.map((vol) => {
        const volKey = `v-${vol.volume}`;
        const isVolCollapsed = Boolean(collapsed[volKey]);
        return (
          <section
            key={volKey}
            className="zz-outline-vol"
            data-testid={`outline-vol-${vol.volume}`}
          >
            <header className="zz-outline-vol__head">
              <button
                type="button"
                className="zz-outline-vol__toggle"
                onClick={() => onToggle(volKey)}
              >
                {isVolCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                <strong>{C.outlineBoard.volumeHeader(vol.volume, vol.title)}</strong>
                <span className="zz-muted zz-tabular">
                  {C.outlineBoard.chapterRange(vol.startChapter, vol.endChapter)}
                </span>
              </button>
              <div className="zz-row">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={readonly}
                  onClick={() => {
                    const lastAct = vol.acts.at(-1);
                    onEdit({
                      kind: "act",
                      volume: vol.volume,
                      isNew: true,
                      value: {
                        id: `v${vol.volume}-a${vol.acts.length + 1}`,
                        title: "",
                        startChapter: lastAct ? lastAct.endChapter + 1 : vol.startChapter,
                        endChapter: vol.endChapter,
                        goal: "",
                      },
                    });
                  }}
                >
                  <Plus size={13} aria-hidden="true" />
                  {C.outlineBoard.addAct}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={readonly}
                  onClick={() => onEdit({ kind: "volume", value: vol, isNew: false })}
                >
                  <Edit3 size={13} aria-hidden="true" />
                </Button>
              </div>
            </header>
            {!isVolCollapsed ? (
              <div className="zz-outline-vol__body">
                {vol.summary ? <p className="zz-outline-vol__summary">{vol.summary}</p> : null}
                {vol.entryCondition || vol.exitGoal ? (
                  <div className="zz-outline-vol__gates">
                    {vol.entryCondition ? (
                      <span>
                        <em>{C.outlineBoard.entryCondition}</em> {vol.entryCondition}
                      </span>
                    ) : null}
                    {vol.exitGoal ? (
                      <span>
                        <em>{C.outlineBoard.exitGoal}</em> {vol.exitGoal}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <div className="zz-outline-acts">
                  {vol.acts.map((act) => {
                    const actOutlines = outlinesForAct(outlines, vol.volume, act);
                    const totalSpan = Math.max(1, act.endChapter - act.startChapter + 1);
                    const writtenCount = chapters.filter(
                      (c) => c.position >= act.startChapter && c.position <= act.endChapter,
                    ).length;
                    const actCollapsed = Boolean(collapsed[act.id]);
                    return (
                      <div
                        key={act.id}
                        className="zz-outline-act"
                        data-testid={`outline-act-${act.id}`}
                      >
                        <header className="zz-outline-act__head">
                          <button
                            type="button"
                            className="zz-outline-act__toggle"
                            onClick={() => onToggle(act.id)}
                          >
                            {actCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            <strong>{act.title}</strong>
                            <span className="zz-muted zz-tabular">
                              {C.outlineBoard.chapterRange(act.startChapter, act.endChapter)}
                            </span>
                            <span className="zz-muted zz-tabular">
                              {C.outlineBoard.actProgress(writtenCount, totalSpan)}
                            </span>
                          </button>
                          <div className="zz-row">
                            <Button
                              size="sm"
                              disabled={readonly}
                              loading={busy === `roll-${act.id}`}
                              data-testid={`roll-act-${act.id}`}
                              onClick={() => onRollAct(vol.volume, act.id)}
                            >
                              <Sparkles size={13} aria-hidden="true" />
                              {C.outlineBoard.rollActOutline}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={readonly}
                              onClick={() =>
                                onEdit({
                                  kind: "act",
                                  volume: vol.volume,
                                  value: act,
                                  isNew: false,
                                })
                              }
                            >
                              <Edit3 size={13} aria-hidden="true" />
                            </Button>
                          </div>
                        </header>
                        {!actCollapsed ? (
                          <div className="zz-outline-act__body">
                            <p className="zz-outline-act__goal">
                              <em>{C.outlineBoard.actGoal}</em> {act.goal}
                              {act.climax ? (
                                <>
                                  {" · "}
                                  <em>{C.outlineBoard.actClimax}</em> {act.climax}
                                </>
                              ) : null}
                            </p>
                            <div className="zz-outline-ch-list">
                              {actOutlines.map(renderChapterCard)}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </section>
        );
      })}
      {unassignedOutlines.length > 0 ? (
        <section className="zz-outline-vol">
          <header className="zz-outline-vol__head">
            <strong>{C.outlineBoard.unassignedOutlines}</strong>
          </header>
          <div className="zz-outline-ch-list">{unassignedOutlines.map(renderChapterCard)}</div>
        </section>
      ) : null}
    </div>
  );
}
