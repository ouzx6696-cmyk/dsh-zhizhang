/** 小说章节与头条草稿共用的源码编辑器（延迟匹配 + ref 防抖暂存）。 */
import React, {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Search } from "lucide-react";
import { COPY, WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import { TextareaSurface } from "./editor";
import { errorText } from "../../format";
import { askConfirm } from "../../state/confirm";
import { FindBar, isShortcut, typingElsewhere } from "./FindBar";
import { type EditorGuardSnapshot } from "./guard";
import { countNonWhitespaceChars } from "./ManuscriptPane";
import { applyScrollRatio, readScrollRatio } from "./reading-position";
import { useDraftStash } from "./useDraftStash";
import { selectionSeed, useSourceFind } from "./useSourceFind";

const c = WORKBENCH_COPY.editor;

function statusOf({
  dirty,
  saving,
  stash,
  text,
}: {
  dirty: boolean;
  saving: boolean;
  stash: { failure: string; stashed: string; titleStashed: boolean };
  text: string;
}) {
  if (saving) return { state: "saving", label: c.saving };
  if (stash.failure) return { state: "failed", label: c.statusStashFailed, title: stash.failure };
  if (!dirty) return { state: "saved", label: c.statusSaved };
  if (stash.stashed === text && stash.titleStashed)
    return { state: "stashed", label: c.statusStashed };
  return { state: "dirty", label: c.statusDirty };
}

export interface SourceEditorProps {
  initial: string;
  title?: string;
  kicker?: string;
  autoFocus?: boolean;
  lead?: React.ReactNode;
  footerRight?: React.ReactNode;
  extra?: (readOnly: boolean) => React.ReactNode;
  editActions?: React.ReactNode;
  titleEditable?: {
    value: string;
    placeholder?: string;
    onChange: (next: string) => void;
  };
  draftTitle?: { value: string; saved: string; restore: (value: string) => void };
  extraDirty?: boolean;
  note?: string;
  hint?: string;
  draftKey: string;
  baseRevision: string;
  saveConfirm?: string;
  emptyConfirm?: string;
  position: React.MutableRefObject<number>;
  jumpLine?: { line: number; nonce: number } | null;
  onSave: (
    text: string,
    baseRevision: string,
    opts?: { stayEditing?: boolean; allowEmpty?: boolean },
  ) => Promise<string>;
  onCancel: () => void;
  onStateChange?: (state: EditorGuardSnapshot | null) => void;
}

export function SourceEditor({
  initial,
  title,
  kicker,
  autoFocus = false,
  lead,
  footerRight,
  extra,
  editActions,
  titleEditable,
  draftTitle,
  extraDirty = false,
  note,
  hint = "",
  draftKey,
  baseRevision,
  saveConfirm = "",
  emptyConfirm = "",
  position,
  jumpLine,
  onSave,
  onCancel,
  onStateChange,
}: SourceEditorProps) {
  const [selectedCount, setSelectedCount] = useState(0);
  const [text, setText] = useState(initial);
  const [savedText, setSavedText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [review, setReview] = useState(false);
  const [scrolledPastHead, setScrolledPastHead] = useState(false);

  useEffect(() => {
    setScrolledPastHead(false);
  }, [draftKey]);

  const root = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const backdrop = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<TextareaSurface | null>(null);
  const guardVersionRef = useRef(0);

  const deferred = useDeferredValue(text);
  const stash = useDraftStash(
    draftKey,
    savedText,
    text,
    baseRevision,
    draftTitle?.value,
    draftTitle?.saved,
    () => field.current?.selectionStart,
  );
  const { find, matches, active, replaced, step, replaceCurrent, replaceAll } = useSourceFind(
    deferred,
    surfaceRef,
  );
  const { open: openFind, close: closeFind } = find;

  const dirty = text !== savedText || extraDirty;
  const latest = useRef({ saving, dirty, discard, hasOffer: !!stash.offer, findOpen: !!find.mode });
  latest.current = { saving, dirty, discard, hasOffer: !!stash.offer, findOpen: !!find.mode };
  const prevExternalRef = useRef({ initial, baseRevision });

  useEffect(() => {
    const prev = prevExternalRef.current;
    if (prev.initial === initial && prev.baseRevision === baseRevision) return;
    prevExternalRef.current = { initial, baseRevision };
    if (latest.current.dirty || latest.current.saving || latest.current.hasOffer) return;
    setText(initial);
    setSavedText(initial);
    stash.markSaved(initial, baseRevision);
  }, [initial, baseRevision, stash]);

  const leaveRef = useRef<() => void>(() => {});
  const saveRef = useRef<(opts?: { stayEditing?: boolean }) => Promise<void>>(async () => {});

  leaveRef.current = () => {
    if (!latest.current.hasOffer) stash.settle();
    onCancel();
  };

  useLayoutEffect(() => {
    if (!field.current) return undefined;
    const surface = new TextareaSurface(field.current, { backdrop: backdrop.current });
    surfaceRef.current = surface;
    return () => {
      surface.dispose();
      surfaceRef.current = null;
    };
  }, []);

  useEffect(() => {
    surfaceRef.current?.setBackdrop(backdrop.current);
  }, [draftKey]);

  const draftTitleVal = draftTitle?.value;
  useLayoutEffect(() => {
    // 每次正文/标题/版本/暂存态变化都显式推进 version，供 prepareLeave 检测等待期间的新输入。
    const version = ++guardVersionRef.current;
    onStateChange?.({
      dirty,
      saving,
      recovering: Boolean(stash.offer),
      version,
      discard: () => leaveRef.current(),
    });
  }, [dirty, saving, onStateChange, stash.offer, text, draftTitleVal, baseRevision]);

  useLayoutEffect(() => () => onStateChange?.(null), [onStateChange]);

  useLayoutEffect(() => {
    if (field.current) {
      applyScrollRatio(field.current, position.current);
      if (autoFocus) field.current.focus({ preventScroll: true });
    }
  }, [position, autoFocus]);

  useEffect(() => {
    if (!jumpLine || !field.current) return;
    const lines = field.current.value.split("\n");
    const targetIdx = Math.min(Math.max(0, jumpLine.line - 1), Math.max(0, lines.length - 1));
    let start = 0;
    for (let i = 0; i < targetIdx; i += 1) start += lines[i].length + 1;
    const end = start + (lines[targetIdx]?.length ?? 0);
    field.current.focus();
    field.current.setSelectionRange(start, end);
    const ratio = lines.length > 1 ? targetIdx / (lines.length - 1) : 0;
    const maxScroll = Math.max(0, field.current.scrollHeight - field.current.clientHeight);
    field.current.scrollTop = Math.round(maxScroll * ratio);
    surfaceRef.current?.syncScroll();
  }, [jumpLine]);

  const save = async (opts?: { stayEditing?: boolean }) => {
    const stayEditing = Boolean(opts?.stayEditing);
    if (saving || stash.offer) return;
    if (!dirty) {
      if (!stayEditing) leaveRef.current();
      return;
    }
    if (saveConfirm && !(await askConfirm(saveConfirm))) return;
    const clearingBody = savedText.trim().length > 0 && text.trim().length === 0;
    if (clearingBody && emptyConfirm && !(await askConfirm(emptyConfirm))) return;
    setSaving(true);
    setError("");
    try {
      const revision = await onSave(text, stash.base, {
        stayEditing,
        ...(clearingBody ? { allowEmpty: true } : {}),
      });
      setSavedText(text);
      setDiscard(false);
      if (stayEditing) stash.markSaved(text, revision, { title: draftTitle?.value });
      else stash.settle();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  saveRef.current = save;

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || event.key === "Process" || event.keyCode === 229) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if (isShortcut(event, "s")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void saveRef.current({ stayEditing: true });
        return;
      }
      if (latest.current.hasOffer) return;
      const findMode = isShortcut(event, "f") ? "find" : isShortcut(event, "h") ? "replace" : "";
      if (!findMode || typingElsewhere(event, root.current)) return;
      event.preventDefault();
      openFind(findMode, selectionSeed(surfaceRef.current));
    };
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  }, [openFind]);

  const escape = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || latest.current.hasOffer) return;
    event.preventDefault();
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const state = latest.current;
    if (state.findOpen) {
      closeFind();
      surfaceRef.current?.focus();
      return;
    }
    if (state.saving) return;
    if (!state.dirty) leaveRef.current();
    else if (!state.discard) setDiscard(true);
    else leaveRef.current();
  };

  const count = useMemo(() => countNonWhitespaceChars(deferred), [deferred]);
  const offer = stash.offer;
  const status = offer
    ? { state: "stashed", label: c.draftOffer, title: c.recoveryBlocked }
    : statusOf({ dirty, saving, stash, text });
  const changedBase = offer && offer.baseRevision !== baseRevision;
  const restore = () => {
    if (!offer) return;
    if (offer.title !== undefined) draftTitle?.restore(offer.title);
    setText(stash.restore());
    const cursor = offer.cursor;
    requestAnimationFrame(() => {
      field.current?.focus();
      if (cursor !== undefined) field.current?.setSelectionRange(cursor, cursor);
    });
    setDiscard(false);
    setReview(false);
  };

  return (
    <div className="zz-editor" data-testid="source-editor" ref={root} onKeyDown={escape}>
      <header className="zz-bar" data-scrolled={scrolledPastHead ? "true" : "false"}>
        <div className="zz-bar-lead">
          {lead ?? <strong className="zz-bar-title">{title || c.title}</strong>}
        </div>
        <div className="zz-bar-actions">
          <Button
            variant="ghost"
            size="sm"
            disabled={Boolean(offer)}
            title={c.shortcuts}
            aria-keyshortcuts="Control+F Control+H"
            onClick={() => find.open("replace", selectionSeed(surfaceRef.current))}
          >
            <Search size={14} aria-hidden="true" />
            {c.findOpen}
          </Button>
          {editActions}
          <Button
            size="sm"
            data-testid="source-editor-cancel"
            onClick={() => {
              if (dirty && !discard) {
                setDiscard(true);
                return;
              }
              leaveRef.current();
            }}
            disabled={saving || Boolean(offer)}
          >
            {discard ? c.discard : dirty ? c.cancel : c.readMode}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="source-editor-save"
            onClick={() => void save({ stayEditing: true })}
            disabled={saving || Boolean(offer)}
          >
            {saving ? c.saving : c.save}
          </Button>
        </div>
      </header>
      {extra?.(Boolean(offer))}
      {kicker ? (
        <div className="zz-editor-paper-head">
          <p className="zz-editor-paper-kicker">{kicker}</p>
          {titleEditable ? (
            <textarea
              rows={1}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  field.current?.focus();
                }
              }}
              className="zz-editor-paper-title-input"
              data-testid="chapter-title-input"
              aria-label={titleEditable.placeholder || title || c.title}
              placeholder={titleEditable.placeholder}
              title={titleEditable.value || titleEditable.placeholder}
              readOnly={Boolean(offer)}
              value={titleEditable.value}
              onChange={(event) =>
                titleEditable.onChange(event.target.value.replace(/[\r\n]+/gu, " "))
              }
            />
          ) : title ? (
            <h2 className="zz-editor-paper-title">{title}</h2>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="zz-editor-note">{note}</p> : null}
      {offer ? (
        <div className="zz-editor-offer" role="group" aria-label={c.draftOffer}>
          <span>
            {!offer.own ? `${c.otherWindowOffer} ` : ""}
            {c.restoreLead(
              new Date(offer.savedAt).toLocaleString(undefined, {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
              }),
              countNonWhitespaceChars(offer.text),
            )}
          </span>
          <Button
            size="sm"
            variant={changedBase ? "primary" : "ghost"}
            onClick={() => setReview(true)}
          >
            {c.reviewDraft}
          </Button>
          {stash.count > 1 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setReview(false);
                stash.rotate();
              }}
            >
              {c.nextOffer(stash.count)}
            </Button>
          ) : null}
          {!changedBase ? (
            <Button size="sm" variant="primary" onClick={restore}>
              {c.restore}
            </Button>
          ) : null}
          {offer.own ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (await askConfirm({ message: c.dropConfirm, danger: true })) stash.drop(false);
              }}
            >
              {c.discardDraft}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={() => stash.drop(false)}>
                {c.otherWindowDismiss}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (await askConfirm({ message: c.otherWindowDiscardConfirm, danger: true })) {
                    stash.drop(true);
                  }
                }}
              >
                {c.otherWindowDiscard}
              </Button>
            </>
          )}
        </div>
      ) : null}
      {offer && review ? (
        <Dialog
          title={c.reviewDraft}
          closeLabel={COPY.close}
          onClose={() => setReview(false)}
          footer={
            <>
              <Button onClick={() => setReview(false)}>{COPY.cancel}</Button>
              <Button variant="primary" onClick={restore}>
                {c.restore}
              </Button>
            </>
          }
        >
          {changedBase ? <p role="alert">{c.changedBase}</p> : null}
          <label>
            {c.officialVersion}
            <textarea
              readOnly
              rows={6}
              className="zz-input zz-input--area"
              value={[draftTitle?.saved, initial].join("\n")}
            />
          </label>
          <label>
            {c.localVersion}
            <textarea
              readOnly
              rows={6}
              className="zz-input zz-input--area"
              value={[offer.title ?? draftTitle?.saved, offer.text].join("\n")}
            />
          </label>
        </Dialog>
      ) : null}
      {find.mode ? (
        <FindBar
          find={find}
          label={c.findPanel}
          index={active}
          total={matches.length}
          status={replaced == null ? undefined : c.replacedAll(replaced)}
          onStep={step}
          onReplace={replaceCurrent}
          onReplaceAll={replaceAll}
          onClose={() => {
            find.close();
            surfaceRef.current?.focus();
          }}
          canReplace
        />
      ) : null}
      {error ? (
        <p className="zz-editor-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="zz-source-field">
        <div ref={backdrop} className="zz-source-backdrop" aria-hidden="true" />
        <textarea
          ref={field}
          className="zz-source-text"
          data-testid="source-editor-input"
          aria-label={title || c.title}
          aria-keyshortcuts="Control+S Control+F Control+H Escape"
          readOnly={Boolean(offer)}
          value={text}
          spellCheck={false}
          onSelect={(event) => {
            const { selectionStart, selectionEnd, value } = event.currentTarget;
            setSelectedCount(
              selectionStart === selectionEnd
                ? 0
                : countNonWhitespaceChars(value.slice(selectionStart, selectionEnd)),
            );
          }}
          onBlur={() => setSelectedCount(0)}
          onScroll={(event) => {
            const box = event.currentTarget;
            position.current = readScrollRatio(box);
            surfaceRef.current?.syncScroll();
            const next = box.scrollTop > 24;
            setScrolledPastHead((prev) => (prev === next ? prev : next));
          }}
          onChange={(event) => {
            setSelectedCount(0);
            setText(event.target.value);
            setDiscard(false);
          }}
        />
      </div>
      <footer className="zz-statusbar">
        <span
          className="zz-source-status"
          data-state={status.state}
          title={status.title}
          role="status"
        >
          {status.label}
          {stash.diskChanged
            ? c.diskChangedSuffix
            : stash.otherStash && !offer
              ? c.otherStashSuffix
              : ""}
        </span>
        <span className="zz-statusbar-item" data-testid="editor-word-count" title={c.words(count)}>
          {selectedCount ? c.selection(selectedCount) : c.words(count)}
        </span>
        <span className="zz-statusbar-spacer" />
        {footerRight ?? <span className="zz-statusbar-item">{hint || c.hint}</span>}
      </footer>
    </div>
  );
}
