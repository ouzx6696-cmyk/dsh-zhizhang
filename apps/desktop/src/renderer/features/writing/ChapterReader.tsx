import React, { useEffect, useState } from "react";
import { BookOpen, Pen, Search } from "lucide-react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Empty, IconButton, Notice, Skeleton } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import { chapterDraftKey } from "@zhizhang/workbench/editor";
import type { FanqieAction, FanqieDerived, FanqieState } from "./fanqie-state";
import type { EditorGuardSnapshot } from "./guard";
import { Manuscript } from "./Manuscript";
import { useReadingPosition } from "./reading-position";
import { SourceEditor } from "./SourceEditor";
import { useReaderFind } from "./useReaderFind";

export interface ChapterReaderProps {
  state: FanqieState;
  view: FanqieDerived;
  dispatch: React.Dispatch<FanqieAction>;
  onSaveChapter: (
    body: string,
    base: string,
    opts?: { title?: string; stayEditing?: boolean; allowEmpty?: boolean },
  ) => Promise<void>;
  onEditState?: (snapshot: EditorGuardSnapshot | null) => void;
  readonly?: boolean;
  actions?: React.ReactNode;
  editActions?: React.ReactNode;
}

const LEADING_CHAPTER_ORDINAL = /^第\s*[零一二三四五六七八九十百千万\d]+\s*[章回节]\s*/;

function stripChapterPrefix(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(LEADING_CHAPTER_ORDINAL, "").trim();
  return stripped || trimmed;
}

export function ChapterReader({
  state,
  view,
  dispatch,
  onSaveChapter,
  onEditState,
  readonly = false,
  actions,
  editActions,
}: ChapterReaderProps) {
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
    return (
      <Empty title={W.reader.pick} description={W.reader.pickHint} icon={<BookOpen size={18} />} />
    );
  }
  const ordinal = view.chapters.findIndex((c) => c.id === current.id) + 1;
  const title = stripChapterPrefix(state.chapter.title || current.title);
  const barTitle = current.title ? stripChapterPrefix(current.title) : "";
  const ordinalText = W.reader.chapterOrdinal(ordinal || 1);
  const showBarTitle = Boolean(barTitle && barTitle !== ordinalText);
  const lead = (
    <>
      <span className="zz-bar-ordinal" data-testid="chapter-ordinal">
        {ordinalText}
      </span>
      {showBarTitle ? <span className="zz-bar-title">{barTitle}</span> : null}
    </>
  );

  const enterEdit = () => {
    if (readonly || state.chapter.status !== "ready") return;
    reading.enter();
    setEditTitle(title);
    setSavedTitle(title);
    dispatch({ type: "edit", value: true });
  };

  if (state.edit && state.chapter.status === "ready") {
    const draftKey = chapterDraftKey({
      work: state.work,
      chapter: current.id,
      slot: "official",
    });
    return (
      <SourceEditor
        key={draftKey}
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
        draftKey={draftKey}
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
    <div className="zz-reader" data-testid="chapter-reader">
      <header className="zz-bar" data-testid="chapter-bar">
        <div className="zz-bar-lead">{lead}</div>
        <div className="zz-bar-actions">
          <IconButton
            size="sm"
            label={W.reader.find}
            title={W.reader.findHint}
            aria-keyshortcuts="Control+F"
            data-testid="chapter-find"
            disabled={state.chapter.status !== "ready"}
            icon={<Search size={16} />}
            onClick={() => find.find.open("find")}
          />
          <IconButton
            size="sm"
            label={W.reader.editLabel}
            data-testid="chapter-edit"
            disabled={readonly || state.chapter.status !== "ready"}
            icon={<Pen size={16} />}
            onClick={enterEdit}
          />
          {actions}
        </div>
      </header>
      {find.bar}
      {state.chapter.status === "error" ? (
        <Notice tone="bad" message={state.chapter.error || W.reader.loadFailed} />
      ) : null}
      <div
        className="zz-reader-body"
        ref={reading.body}
        tabIndex={0}
        data-testid="chapter-body"
        onDoubleClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button, a, input")) return;
          enterEdit();
        }}
      >
        {state.chapter.status === "loading" ? (
          <div className="zz-manuscript">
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
      <footer className="zz-statusbar">
        <span className="zz-statusbar-item">{W.editor.words(current.wordCount)}</span>
        <span className="zz-statusbar-spacer" />
        <span className="zz-statusbar-item">{W.reader.doubleClickHint}</span>
      </footer>
    </div>
  );
}
