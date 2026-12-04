import React, { useState } from "react";
import {
  BookOpenText,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit3,
  Plus,
  Sparkles,
} from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import type { ChapterOutlineItem, WorkPlanView } from "@zhizhang/fanqie";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import type { ActReadRequest } from "./ActContinuousReader";
import { moveOutlineToAct } from "./outline-reorder";
import { OutlineChapterCard } from "./OutlineChapterCard";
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
  onAcceptAct,
  onReadAct,
  onReorderOutlines,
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
  onAcceptAct?: (volume: number, act: WorkPlanView["volumes"][number]["acts"][number]) => void;
  onReadAct?: (req: ActReadRequest) => void;
  onReorderOutlines: (nextOutlines: ChapterOutlineItem[]) => void;
}) {
  const [dragPos, setDragPos] = useState<number | null>(null);
  const [overPos, setOverPos] = useState<number | null>(null);
  const [overActId, setOverActId] = useState<string | null>(null);

  const canDrag = !readonly && !busy;

  const clearDrag = () => {
    setDragPos(null);
    setOverPos(null);
    setOverActId(null);
  };

  const renderChapterCard = (
    item: ChapterOutlineItem,
    list: readonly ChapterOutlineItem[],
    index: number,
  ) => (
    <OutlineChapterCard
      key={item.position}
      item={item}
      prevItem={index > 0 ? list[index - 1] : undefined}
      nextItem={index < list.length - 1 ? list[index + 1] : undefined}
      outlines={outlines}
      existing={chapterByPos.get(item.position)}
      canDrag={canDrag}
      dragPos={dragPos}
      overPos={overPos}
      readonly={readonly}
      busy={busy}
      onSetDragPos={setDragPos}
      onSetOverPos={setOverPos}
      onClearActHover={() => setOverActId(null)}
      onClearDrag={clearDrag}
      onReorderOutlines={onReorderOutlines}
      onOpenChapter={onOpenChapter}
      onCreateFromOutline={onCreateFromOutline}
      onEdit={onEdit}
    />
  );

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
                    const maxActIndex = vol.acts.reduce((max, item) => {
                      const matched = /-a(\d+)$/.exec(item.id);
                      return matched ? Math.max(max, Number(matched[1])) : max;
                    }, vol.acts.length);
                    onEdit({
                      kind: "act",
                      volume: vol.volume,
                      isNew: true,
                      value: {
                        id: `v${vol.volume}-a${maxActIndex + 1}`,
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
                  aria-label={C.outlineBoard.editVolume}
                  title={C.outlineBoard.editVolume}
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
                        data-drag-over={overActId === act.id ? "true" : undefined}
                        onDragOver={(e) => {
                          if (dragPos === null) return;
                          e.preventDefault();
                          setOverPos(null);
                          setOverActId(act.id);
                        }}
                        onDragLeave={() => {
                          if (overActId === act.id) setOverActId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragPos !== null) {
                            onReorderOutlines(moveOutlineToAct(outlines, dragPos, vol.volume, act));
                          }
                          clearDrag();
                        }}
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
                            {onReadAct && writtenCount > 0 ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                data-testid={`read-act-${act.id}`}
                                onClick={() =>
                                  onReadAct({
                                    title: act.title,
                                    goal: act.goal,
                                    actId: act.id,
                                    volume: vol.volume,
                                    startChapter: act.startChapter,
                                    endChapter: act.endChapter,
                                  })
                                }
                              >
                                <BookOpenText size={13} aria-hidden="true" />
                                {C.outlineBoard.readActContinuously}
                              </Button>
                            ) : null}
                            {onAcceptAct && writtenCount > 0 ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={readonly}
                                loading={busy === `accept-${act.id}`}
                                data-testid={`accept-act-${act.id}`}
                                onClick={() => onAcceptAct(vol.volume, act)}
                              >
                                <CheckCircle2 size={13} aria-hidden="true" />
                                {act.acceptedAt
                                  ? C.outlineBoard.actAcceptedBadge
                                  : C.outlineBoard.acceptAct}
                              </Button>
                            ) : null}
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
                              aria-label={C.outlineBoard.editAct}
                              title={C.outlineBoard.editAct}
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
                              {act.hookTrigger ? (
                                <>
                                  {" · "}
                                  <em>{C.outlineBoard.actHookTrigger}</em> {act.hookTrigger}
                                </>
                              ) : null}
                              {act.antagonistAgenda ? (
                                <>
                                  {" · "}
                                  <em>{C.outlineBoard.actAntagonist}</em> {act.antagonistAgenda}
                                </>
                              ) : null}
                              {act.stateLockIn || act.stateLockOut ? (
                                <>
                                  {" · "}
                                  <em>{C.outlineBoard.actLocks}</em> {act.stateLockIn || "—"} →{" "}
                                  {act.stateLockOut || "—"}
                                </>
                              ) : null}
                            </p>
                            <div className="zz-outline-ch-list">
                              {actOutlines.map((item, idx) =>
                                renderChapterCard(item, actOutlines, idx),
                              )}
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
          <div className="zz-outline-ch-list">
            {unassignedOutlines.map((item, idx) =>
              renderChapterCard(item, unassignedOutlines, idx),
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
