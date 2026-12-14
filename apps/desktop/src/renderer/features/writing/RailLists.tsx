/** 左栏章节列表、头条文章列表与头条进度条。 */
import React, { useMemo, useState } from "react";
import { RailSearch } from "./RailSearch";
import { BookOpen, Newspaper } from "lucide-react";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Empty, Notice, Skeleton, Steps } from "@zhizhang/ui/primitives";
import {
  ARTICLE_STEPS,
  articleProgress,
  statusChipTone,
  statusLabel,
  type StatusMode,
} from "@zhizhang/ui/status";

export interface ChapterNavItem {
  position: number;
  id: string;
  title: string;
  status: string;
  wordCount: number;
}

function StatusDot({ status, mode = "fanqie" }: { status?: string; mode?: StatusMode }) {
  const label = statusLabel(mode, status);
  return (
    <span
      className="zz-nav-dot"
      data-tone={statusChipTone(mode, status)}
      role="img"
      aria-label={label}
      title={label}
    />
  );
}

const ChapterRow = React.memo(function ChapterRow({
  chapter,
  previous,
  active,
  awaiting,
  onSelect,
}: {
  chapter: ChapterNavItem;
  previous: number;
  active: boolean;
  awaiting: boolean;
  onSelect: (id: string) => void;
}) {
  const ordinal =
    chapter.position === 0 ? W.reader.prologue : W.reader.chapterOrdinal(chapter.position);
  return (
    <li role="none">
      <button
        type="button"
        role="option"
        aria-selected={active}
        data-testid="chapter-item"
        title={`${ordinal} · ${chapter.title || chapter.id} · ${awaiting ? W.list.pending : statusLabel("fanqie", chapter.status)}`}
        data-chapter-id={chapter.id}
        data-status={chapter.status}
        data-awaiting={awaiting ? "true" : undefined}
        className={active ? "zz-nav-item zz-nav-item--on" : "zz-nav-item"}
        onClick={() => onSelect(chapter.id)}
      >
        {awaiting ? (
          <span className="zz-nav-dot" data-tone="decide" role="img" aria-label={W.list.pending} />
        ) : (
          <StatusDot status={chapter.status} mode="fanqie" />
        )}
        <span className="zz-nav-index">
          {chapter.position === 0 ? W.list.prologueShort : W.list.ordinal(chapter.position)}
        </span>
        <span className="zz-nav-title">
          {chapter.title || chapter.id}
          {chapter.position > previous + 1 ? (
            <small>{W.list.missingGap(chapter.position - previous - 1)}</small>
          ) : null}
        </span>
        <span className="zz-nav-meta">{W.list.words(chapter.wordCount)}</span>
      </button>
    </li>
  );
});

export function ChapterList({
  chapters,
  selectedId,
  awaitingIds,
  onSelect,
}: {
  chapters: readonly ChapterNavItem[];
  selectedId: string;
  awaitingIds?: ReadonlySet<string>;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const number = q.match(/^(?:第\s*)?(\d+)(?:\s*章)?$/u);
    return chapters
      .map((chapter, index) => ({ chapter, previous: chapters[index - 1]?.position ?? 0 }))
      .filter(({ chapter }) => {
        if (!q) return true;
        if (number) return chapter.position === Number(number[1]);
        const ordinal =
          chapter.position === 0
            ? W.reader.prologue
            : W.reader.chapterKicker(chapter.position).replaceAll(" ", "");
        return [
          chapter.title,
          chapter.id,
          ordinal,
          statusLabel("fanqie", chapter.status),
          awaitingIds?.has(chapter.id) ? W.list.pending : "",
        ].some((value) => value.toLowerCase().includes(q));
      });
  }, [query, chapters, awaitingIds]);
  if (!chapters.length) {
    return (
      <Empty title={W.list.empty} description={W.list.emptyHint} icon={<BookOpen size={18} />} />
    );
  }
  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!visible.length) return;
    const focusedId =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.chapterId
        : undefined;
    const idx = visible.findIndex(({ chapter }) => chapter.id === (focusedId || selectedId));
    let nextIdx = -1;
    if (event.key === "ArrowDown") nextIdx = Math.min(visible.length - 1, idx + 1);
    else if (event.key === "ArrowUp") nextIdx = Math.max(0, idx <= 0 ? 0 : idx - 1);
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = visible.length - 1;
    if (nextIdx >= 0 && nextIdx !== idx) {
      event.preventDefault();
      const target = visible[nextIdx].chapter;
      onSelect(target.id);
      const btn = event.currentTarget.querySelector<HTMLButtonElement>(
        `button[data-chapter-id="${CSS.escape(target.id)}"]`,
      );
      btn?.focus();
    }
  };
  return (
    <>
      <RailSearch
        query={query}
        label={W.list.searchChapter}
        matches={visible.length}
        onChange={setQuery}
      />
      {!visible.length ? (
        <p className="zz-rail__empty">{W.list.noResults}</p>
      ) : (
        <ul
          className="zz-nav-list"
          role="listbox"
          aria-label={W.list.chapters}
          data-testid="chapter-list"
          onKeyDown={onListKeyDown}
        >
          {visible.map(({ chapter: ch, previous }) => (
            <ChapterRow
              key={ch.id}
              chapter={ch}
              previous={previous}
              active={ch.id === selectedId}
              awaiting={Boolean(awaitingIds?.has(ch.id))}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </>
  );
}

export function ArticleList({
  rows,
  selectedId,
  loading,
  error,
  onSelect,
}: {
  rows: readonly ArticleRowView[];
  selectedId: string;
  loading?: boolean;
  error?: string | null;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .map((row, index) => ({ row, index }))
      .filter(
        ({ row }) =>
          !q ||
          [row.title, row.id, row.genre, statusLabel("toutiao", row.status)].some((value) =>
            value.toLowerCase().includes(q),
          ),
      );
  }, [rows, query]);
  if (loading && !rows.length) return <Skeleton lines={6} />;
  if (error) return <Notice tone="bad" message={error} />;
  if (!rows.length) {
    return (
      <Empty
        title={W.list.emptyArticles}
        description={W.list.emptyArticlesHint}
        icon={<Newspaper size={18} />}
      />
    );
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!visible.length) return;
    const currentIndex = visible.findIndex(
      ({ row }) =>
        row.id ===
        (event.target instanceof HTMLElement
          ? (event.target.closest("button")?.dataset.articleId ?? selectedId)
          : selectedId),
    );
    let nextIndex: number;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : Math.min(visible.length - 1, currentIndex + 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = visible.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const target = visible[nextIndex]?.row;
    if (target) {
      onSelect(target.id);
      const btn = event.currentTarget.querySelector<HTMLButtonElement>(
        `button[data-article-id="${CSS.escape(target.id)}"]`,
      );
      btn?.focus();
    }
  };
  return (
    <>
      <RailSearch
        query={query}
        label={W.list.searchArticle}
        matches={visible.length}
        onChange={setQuery}
      />
      {!visible.length ? (
        <p className="zz-rail__empty">{W.list.noResults}</p>
      ) : (
        <ul
          className="zz-nav-list"
          role="listbox"
          aria-label={W.list.articles}
          data-testid="article-list"
          onKeyDown={onKeyDown}
        >
          {visible.map(({ row, index }) => {
            const active = row.id === selectedId;
            return (
              <li key={row.id} role="none">
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid="article-item"
                  title={row.title || row.id}
                  data-article-id={row.id}
                  data-status={row.status}
                  className={active ? "zz-nav-item zz-nav-item--on" : "zz-nav-item"}
                  onClick={() => onSelect(row.id)}
                >
                  <StatusDot status={row.status} mode="toutiao" />
                  <span className="zz-nav-index">{W.list.ordinal(index + 1)}</span>
                  <span className="zz-nav-title">{row.title || row.id}</span>
                  <span className="zz-nav-meta">
                    {row.qaScore != null ? W.list.score(row.qaScore) : row.genre}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export function ArticleProgress({
  selected,
  lastDeliveryPath,
}: {
  selected: ArticleRowView;
  lastDeliveryPath: string;
}) {
  return (
    <div className="zz-article-progress">
      <Steps
        steps={[...ARTICLE_STEPS]}
        current={articleProgress({ status: selected.status })}
        label={W.toutiao.steps}
      />
      <span className="zz-article-meta">{W.toutiao.meta(selected.genre, selected.driver)}</span>
      {lastDeliveryPath ? (
        <Notice tone="ok" message={W.toutiao.delivered(lastDeliveryPath)} />
      ) : null}
    </div>
  );
}
