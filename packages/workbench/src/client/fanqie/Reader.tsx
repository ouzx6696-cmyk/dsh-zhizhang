import React, { useEffect, useState } from "react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { IconButton } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import { chapterDraftKey } from "../../editor/drafts.js";
import { Callout, Empty, Icon, Skeleton } from "../shared/components.js";
import { Manuscript } from "../shared/Manuscript.js";
import { useReadingPosition } from "../shared/reading-position.js";
import { SourceEditor } from "../shared/SourceEditor.js";
import { useReaderFind } from "../shared/useReaderFind.js";
import type { EditorGuardSnapshot } from "../shared/useSourceGuard.js";
import type { FanqieAction, FanqieDerived, FanqieState } from "./state.js";

export interface ReaderProps {
  state: FanqieState;
  view: FanqieDerived;
  dispatch: React.Dispatch<FanqieAction>;
  onSaveChapter: (
    body: string,
    base: string,
    opts?: { title?: string; stayEditing?: boolean; allowEmpty?: boolean },
  ) => Promise<void>;
  onEditState?: (snapshot: EditorGuardSnapshot | null) => void;
  /** 章节条右侧的写作台动作（按幕连读、双栏参考、定稿等）。 */
  actions?: React.ReactNode;
  /** 编辑态下保留的轻量动作（例如双栏参考切换）。 */
  editActions?: React.ReactNode;
}

const LEADING_CHAPTER_ORDINAL = /^第\s*[零一二三四五六七八九十百千万\d]+\s*[章回节]\s*/;

function stripChapterPrefix(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(LEADING_CHAPTER_ORDINAL, "").trim();
  return stripped || trimmed;
}

/**
 * 章节阅读 / 编辑：同一条章节条、同一列稿纸、同一个状态栏。
 * 编辑态只是把阅读稿纸换成同版式的源码框，文字列的位置与宽度不变。
 */
export function Reader({
  state,
  view,
  dispatch,
  onSaveChapter,
  onEditState,
  actions,
  editActions,
}: ReaderProps) {
  const readyText = state.chapter.status === "ready" && !state.edit ? state.chapter.body : null;
  const reading = useReadingPosition<HTMLDivElement>(readyText);
  const find = useReaderFind(reading.body, !state.edit && state.chapter.status === "ready");
  const { setText: setFindText } = find;
  const [editTitle, setEditTitle] = useState("");
  const [savedTitle, setSavedTitle] = useState("");

  useEffect(() => {
    setFindText(state.chapter.body);
  }, [state.chapter.body, setFindText]);

  const current = view.current;
  if (!current) {
    return <Empty title={W.reader.pick} hint={W.reader.pickHint} icon="book" />;
  }
  const ordinal = view.chapters.findIndex((c) => c.id === current.id) + 1;
  const title = stripChapterPrefix(state.chapter.title || current.title);
  const barTitle = current.title ? stripChapterPrefix(current.title) : "";
  const ordinalText = W.reader.chapterOrdinal(ordinal || 1);
  const showBarTitle = Boolean(barTitle && barTitle !== ordinalText);
  const lead = (
    <>
      <span className="wb-bar-ordinal" data-testid="chapter-ordinal">
        {ordinalText}
      </span>
      {showBarTitle ? <span className="wb-bar-title">{barTitle}</span> : null}
    </>
  );

  const enterEdit = () => {
    if (state.chapter.status !== "ready") return;
    reading.enter();
    setEditTitle(title);
    setSavedTitle(title);
    dispatch({ type: "edit", value: true });
  };

  if (state.edit && state.chapter.status === "ready") {
    return (
      <SourceEditor
        initial={state.chapter.body}
        kicker={W.reader.chapterKicker(ordinal || 1)}
        title={editTitle || title}
        titleEditable={{
          value: editTitle,
          placeholder: title,
          onChange: setEditTitle,
        }}
        extraDirty={Boolean(editTitle.trim()) && editTitle.trim() !== savedTitle.trim()}
        editActions={editActions}
        lead={lead}
        draftKey={chapterDraftKey({
          work: state.work,
          chapter: current.id,
          slot: "official",
        })}
        baseRevision={state.chapter.revision || current.revision}
        emptyConfirm={W.editor.confirmClearChapter}
        position={reading.position}
        onSave={async (body, base, opts) => {
          const nextTitle = editTitle.trim();
          await onSaveChapter(body, base, {
            stayEditing: opts?.stayEditing,
            ...(opts?.allowEmpty ? { allowEmpty: true } : {}),
            ...(nextTitle && nextTitle !== savedTitle.trim() ? { title: nextTitle } : {}),
          });
          if (nextTitle) setSavedTitle(nextTitle);
          else setEditTitle(savedTitle);
        }}
        onCancel={() => {
          reading.leave();
          dispatch({ type: "edit", value: false });
        }}
        onStateChange={onEditState}
      />
    );
  }

  return (
    <div className="wb-reader" data-testid="chapter-reader">
      <header className="wb-bar" data-testid="chapter-bar">
        <div className="wb-bar-lead">{lead}</div>
        <div className="wb-bar-actions">
          <IconButton
            size="sm"
            label={W.reader.find}
            title={W.reader.findHint}
            aria-keyshortcuts="Control+F"
            data-testid="chapter-find"
            disabled={state.chapter.status !== "ready"}
            icon={<Icon name="search" size={16} />}
            onClick={() => find.find.open("find")}
          />
          <IconButton
            size="sm"
            label={W.reader.editLabel}
            data-testid="chapter-edit"
            disabled={state.chapter.status !== "ready"}
            icon={<Icon name="pen" size={16} />}
            onClick={enterEdit}
          />
          {actions}
        </div>
      </header>
      {find.bar}
      {state.chapter.status === "error" ? (
        <Callout tone="danger">{state.chapter.error || W.reader.loadFailed}</Callout>
      ) : null}
      <div
        className="wb-reader-body"
        ref={reading.body}
        tabIndex={0}
        data-testid="chapter-body"
        onDoubleClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button, a, input")) return;
          enterEdit();
        }}
      >
        {state.chapter.status === "loading" ? (
          <div className="wb-manuscript">
            <Skeleton lines={10} />
          </div>
        ) : (
          <Manuscript
            text={state.chapter.body}
            kicker={W.reader.chapterKicker(ordinal || 1)}
            title={title}
            meta={[statusLabel("fanqie", current.status), W.editor.words(current.wordCount)]}
            emptyText={W.reader.emptyClickHint}
            query={find.find.mode ? find.find.query : ""}
            matchCase={find.find.matchCase}
            activeMatch={find.active}
          />
        )}
      </div>
      <footer className="wb-statusbar">
        <span className="wb-statusbar-item">{W.editor.words(current.wordCount)}</span>
        <span className="wb-statusbar-spacer" />
        <span className="wb-statusbar-item">{W.reader.doubleClickHint}</span>
      </footer>
    </div>
  );
}
