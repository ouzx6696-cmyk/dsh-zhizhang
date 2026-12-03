import React from "react";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Empty, StatusDot, cx } from "../shared/components.js";

export interface ChapterListProps {
  chapters: readonly ChapterRowView[];
  selectedId: string;
  /** 正等待作者拍板候选稿的章节 ID 集合：状态点显赭橙。 */
  awaitingIds?: ReadonlySet<string>;
  onSelect: (id: string) => void;
}

const ChapterRow = React.memo(function ChapterRow({
  chapter,
  index,
  active,
  awaiting,
  onSelect,
}: {
  chapter: ChapterRowView;
  index: number;
  active: boolean;
  awaiting: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <li role="none">
      <button
        type="button"
        role="option"
        aria-selected={active}
        data-testid="chapter-item"
        data-chapter-id={chapter.id}
        data-status={chapter.status}
        data-awaiting={awaiting ? "true" : undefined}
        className={cx("wb-list-item", active && "wb-list-item-on")}
        onClick={() => onSelect(chapter.id)}
      >
        {awaiting ? (
          <span className="wb-dot" data-tone="decide" aria-hidden="true" />
        ) : (
          <StatusDot status={chapter.status} mode="fanqie" />
        )}
        <span className="wb-list-index" aria-hidden="true">
          {W.list.ordinal(index + 1)}
        </span>
        <span className="wb-list-title">{chapter.title || chapter.id}</span>
        <span className="wb-list-meta">{W.list.words(chapter.wordCount)}</span>
      </button>
    </li>
  );
});

export function ChapterList({ chapters, selectedId, awaitingIds, onSelect }: ChapterListProps) {
  if (!chapters.length) {
    return <Empty title={W.list.empty} hint={W.list.emptyHint} icon="book" />;
  }
  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!chapters.length) return;
    const idx = chapters.findIndex((c) => c.id === selectedId);
    let nextIdx = -1;
    if (event.key === "ArrowDown") nextIdx = Math.min(chapters.length - 1, idx + 1);
    else if (event.key === "ArrowUp") nextIdx = Math.max(0, idx <= 0 ? 0 : idx - 1);
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = chapters.length - 1;
    if (nextIdx >= 0 && nextIdx !== idx) {
      event.preventDefault();
      onSelect(chapters[nextIdx].id);
    }
  };
  return (
    <ul
      className="wb-list"
      role="listbox"
      aria-label={W.list.chapters}
      data-testid="chapter-list"
      onKeyDown={onListKeyDown}
    >
      {chapters.map((ch, index) => (
        <ChapterRow
          key={ch.id}
          chapter={ch}
          index={index}
          active={ch.id === selectedId}
          awaiting={Boolean(awaitingIds?.has(ch.id))}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}
