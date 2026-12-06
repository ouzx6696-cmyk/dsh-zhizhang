import React from "react";
import { ArrowDown, ArrowUp, Edit3, FilePlus2, GripVertical } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Badge, Button, IconButton } from "@zhizhang/ui/primitives";
import { statusChipTone, statusLabel } from "@zhizhang/ui/status";
import type { ChapterOutlineItem } from "@zhizhang/fanqie";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import { reorderChapterOutline, swapChapterOutlines } from "./outline-reorder";
import type { OutlineEditTarget } from "./OutlineEditDialog";

const C = DESKTOP_COPY;

export function OutlineChapterCard({
  item,
  prevItem,
  nextItem,
  outlines,
  existing,
  canDrag,
  dragPos,
  overPos,
  readonly,
  busy,
  onSetDragPos,
  onSetOverPos,
  onClearActHover,
  onClearDrag,
  onReorderOutlines,
  onOpenChapter,
  onCreateFromOutline,
  onEdit,
}: {
  item: ChapterOutlineItem;
  prevItem?: ChapterOutlineItem;
  nextItem?: ChapterOutlineItem;
  outlines: readonly ChapterOutlineItem[];
  existing?: ChapterRowView;
  canDrag: boolean;
  dragPos: number | null;
  overPos: number | null;
  readonly: boolean;
  busy: string;
  onSetDragPos: (pos: number) => void;
  onSetOverPos: (pos: number | null) => void;
  onClearActHover: () => void;
  onClearDrag: () => void;
  onReorderOutlines: (nextOutlines: ChapterOutlineItem[]) => void;
  onOpenChapter: (id: string) => void;
  onCreateFromOutline: (position: number) => void;
  onEdit: (target: OutlineEditTarget) => void;
}) {
  return (
    <div
      className="zz-outline-ch"
      data-testid="outline-chapter-row"
      data-position={item.position}
      data-drag-over={overPos === item.position && dragPos !== item.position ? "true" : undefined}
      draggable={canDrag}
      onDragStart={(e) => {
        if (!canDrag) return;
        onSetDragPos(item.position);
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(item.position));
      }}
      onDragOver={(e) => {
        if (dragPos === null || dragPos === item.position) return;
        e.preventDefault();
        e.stopPropagation();
        onClearActHover();
        onSetOverPos(item.position);
      }}
      onDragLeave={() => {
        if (overPos === item.position) onSetOverPos(null);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (dragPos !== null && dragPos !== item.position) {
          onReorderOutlines(reorderChapterOutline(outlines, dragPos, item.position));
        }
        onClearDrag();
      }}
      onDragEnd={onClearDrag}
    >
      {canDrag ? (
        <span className="zz-outline-ch__grip" title={C.outlineBoard.dragHint} aria-hidden="true">
          <GripVertical size={13} />
        </span>
      ) : null}
      <div className="zz-outline-ch__main">
        <div className="zz-outline-ch__head">
          <span className="zz-outline-ch__pos zz-tabular">
            {C.outlineBoard.chapterTag(item.position)}
          </span>
          <strong className="zz-outline-ch__title">{item.title}</strong>
          {existing ? (
            <Badge size="xs" variant="dot" tone={statusChipTone("fanqie", existing.status)}>
              {statusLabel("fanqie", existing.status)}
            </Badge>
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
        {!readonly ? (
          <>
            <IconButton
              size="xs"
              variant="ghost"
              label={C.outlineBoard.moveUp}
              data-testid={`outline-move-up-${item.position}`}
              disabled={Boolean(busy) || !prevItem}
              icon={<ArrowUp size={12} />}
              onClick={() => {
                if (prevItem) {
                  onReorderOutlines(
                    swapChapterOutlines(outlines, item.position, prevItem.position),
                  );
                }
              }}
            />
            <IconButton
              size="xs"
              variant="ghost"
              label={C.outlineBoard.moveDown}
              data-testid={`outline-move-down-${item.position}`}
              disabled={Boolean(busy) || !nextItem}
              icon={<ArrowDown size={12} />}
              onClick={() => {
                if (nextItem) {
                  onReorderOutlines(
                    swapChapterOutlines(outlines, item.position, nextItem.position),
                  );
                }
              }}
            />
          </>
        ) : null}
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
}
