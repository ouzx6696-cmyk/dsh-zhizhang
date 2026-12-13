import React, { useEffect, useRef, useState } from "react";
import { BookOpen, Pen } from "lucide-react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Button, Empty, Notice } from "@zhizhang/ui/primitives";
import { statusLabel } from "@zhizhang/ui/status";
import { useDesktop } from "../../state/store";
import { chapterDraftKey } from "./editor";
import type { FanqieAction, FanqieDerived, FanqieState } from "./fanqie-state";
import type { EditorGuardSnapshot } from "./guard";
import { ManuscriptPane } from "./ManuscriptPane";
import { useReadingPosition } from "./reading-position";
import { SourceEditor } from "./SourceEditor";

export interface ChapterReaderProps {
  state: FanqieState;
  view: FanqieDerived;
  dispatch: React.Dispatch<FanqieAction>;
  onSaveChapter: (
    body: string,
    base: string,
    opts?: { title?: string; stayEditing?: boolean; allowEmpty?: boolean },
  ) => Promise<string | undefined>;
  onEditState?: (snapshot: EditorGuardSnapshot | null) => void;
  readonly?: boolean;
  jumpLine?: { line: number; nonce: number } | null;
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
  jumpLine,
  actions,
  editActions,
}: ChapterReaderProps) {
  const workTitle = useDesktop((s) => s.selected?.label ?? "");
  const isEditing = !readonly && state.edit && state.chapter.status === "ready";
  const readyText = state.chapter.status === "ready" && !isEditing ? state.chapter.body : null;
  const reading = useReadingPosition<HTMLDivElement>(readyText);
  const [editTitle, setEditTitle] = useState("");
  const [savedTitle, setSavedTitle] = useState("");
  const [explicitEnter, setExplicitEnter] = useState(false);
  const lastSyncedKeyRef = useRef("");
  const editTitleRef = useRef(editTitle);
  editTitleRef.current = editTitle;
  const savedTitleRef = useRef(savedTitle);
  savedTitleRef.current = savedTitle;

  const current = view.current;
  const currentId = current?.id ?? "";
  const rawTitle = current ? stripChapterPrefix(state.chapter.title || current.title) : "";
  useEffect(() => {
    if (state.chapter.status !== "ready" || !currentId) return;
    if (lastSyncedKeyRef.current !== state.chapter.key) {
      lastSyncedKeyRef.current = state.chapter.key;
      setEditTitle(rawTitle);
      setSavedTitle(rawTitle);
      return;
    }
    if (
      rawTitle !== savedTitleRef.current &&
      editTitleRef.current.trim() === savedTitleRef.current.trim()
    ) {
      setEditTitle(rawTitle);
      setSavedTitle(rawTitle);
    }
  }, [state.chapter.status, state.chapter.key, currentId, rawTitle]);

  if (!current) {
    return (
      <Empty title={W.reader.pick} description={W.reader.pickHint} icon={<BookOpen size={18} />} />
    );
  }
  const ordinal = current.position;
  const title = rawTitle;
  const barTitle = current.title ? stripChapterPrefix(current.title) : "";
  const ordinalText = ordinal === 0 ? W.reader.prologue : W.reader.chapterOrdinal(ordinal);
  const showBarTitle = Boolean(barTitle && barTitle !== ordinalText);
  const lead = (
    <>
      <span className="zz-bar-ordinal" data-testid="chapter-ordinal">
        {ordinalText}
      </span>
      {showBarTitle ? <span className="zz-bar-title">{barTitle}</span> : null}
    </>
  );

  const statusLocation = workTitle ? `${workTitle} / ${ordinalText}` : ordinalText;

  const enterEdit = () => {
    if (readonly || state.chapter.status !== "ready") return;
    reading.enter();
    setEditTitle(title);
    setSavedTitle(title);
    setExplicitEnter(true);
    dispatch({ type: "edit", value: true });
  };

  if (isEditing) {
    const draftKey = chapterDraftKey({
      work: state.work,
      chapter: current.id,
      slot: "official",
    });
    return (
      <SourceEditor
        key={draftKey}
        initial={state.chapter.body}
        autoFocus={explicitEnter}
        kicker={ordinal === 0 ? W.reader.prologue : W.reader.chapterKicker(ordinal)}
        title={editTitle || title}
        draftTitle={{
          value: editTitle,
          saved: lastSyncedKeyRef.current === state.chapter.key ? savedTitle : rawTitle,
          restore: setEditTitle,
        }}
        titleEditable={{
          value: editTitle,
          placeholder: title,
          onChange: setEditTitle,
        }}
        extraDirty={Boolean(editTitle.trim()) && editTitle.trim() !== savedTitle.trim()}
        editActions={editActions}
        lead={lead}
        footerRight={<span className="zz-statusbar-item">{statusLocation}</span>}
        draftKey={draftKey}
        baseRevision={state.chapter.revision || current.revision}
        emptyConfirm={W.editor.confirmClearChapter}
        position={reading.position}
        jumpLine={jumpLine}
        onSave={async (body, base, opts) => {
          const nextTitle = editTitle.trim();
          const revision = await onSaveChapter(body, base, {
            stayEditing: opts?.stayEditing,
            ...(opts?.allowEmpty ? { allowEmpty: true } : {}),
            ...(nextTitle && nextTitle !== savedTitle.trim() ? { title: nextTitle } : {}),
          });
          if (!revision) throw new Error(W.editor.changed);
          if (nextTitle) setSavedTitle(nextTitle);
          if (editTitleRef.current === editTitle) setEditTitle(nextTitle || savedTitle);
          return revision;
        }}
        onCancel={() => {
          reading.leave();
          setExplicitEnter(false);
          dispatch({ type: "edit", value: false });
        }}
        onStateChange={onEditState}
      />
    );
  }

  return (
    <ManuscriptPane
      testId="chapter-reader"
      barTestId="chapter-bar"
      findTestId="chapter-find"
      bodyTestId="chapter-body"
      lead={lead}
      editTrigger={
        <Button
          size="xs"
          variant="ghost"
          data-testid="chapter-edit"
          disabled={readonly || state.chapter.status !== "ready"}
          onClick={enterEdit}
        >
          <Pen size={13} aria-hidden="true" />
          {W.reader.editLabel}
        </Button>
      }
      actions={actions}
      banner={
        state.chapter.status === "error" ? (
          <Notice tone="bad" message={state.chapter.error || W.reader.loadFailed} />
        ) : null
      }
      reading={reading}
      jumpLine={jumpLine}
      ready={!isEditing && state.chapter.status === "ready"}
      loading={state.chapter.status === "loading"}
      text={state.chapter.body}
      kicker={ordinal === 0 ? W.reader.prologue : W.reader.chapterKicker(ordinal)}
      title={title}
      meta={[statusLabel("fanqie", current.status), W.editor.words(current.wordCount)]}
      emptyText={W.reader.emptyClickHint}
      onDoubleClick={enterEdit}
      footer={
        <>
          <span className="zz-statusbar-item">{statusLabel("fanqie", current.status)}</span>
          <span className="zz-statusbar-item">{W.editor.words(current.wordCount)}</span>
          <span className="zz-statusbar-spacer" />
          <span className="zz-statusbar-item">{statusLocation}</span>
        </>
      }
    />
  );
}
