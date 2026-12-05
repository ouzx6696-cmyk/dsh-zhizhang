/** Full-chapter source editor shared by the novel and Toutiao readers. */
import React, {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import { TextareaSurface } from "../../editor/TextareaSurface.js";
import { Icon } from "./components.js";
import { confirmAction } from "./confirm.js";
import { FindBar, isShortcut, typingElsewhere } from "./FindBar.js";
import { applyScrollRatio, readScrollRatio } from "./reading-position.js";
import { useDraftStash } from "./useDraftStash.js";
import { selectionSeed, useSourceFind } from "./useSourceFind.js";
import { type EditorGuardSnapshot } from "./useSourceGuard.js";

const c = WORKBENCH_COPY.editor;
const WHITESPACE = /\s+/g;
const SURROGATE_PAIR = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

function countNonWhitespaceChars(text: string): number {
  const solid = text.replace(WHITESPACE, "");
  return solid.length - (solid.match(SURROGATE_PAIR)?.length ?? 0);
}

function statusOf({
  dirty,
  saving,
  stash,
  text,
}: {
  dirty: boolean;
  saving: boolean;
  stash: { failure: string; stashed: string };
  text: string;
}) {
  if (saving) return { state: "saving", label: c.saving };
  if (stash.failure) return { state: "failed", label: c.statusStashFailed, title: stash.failure };
  if (!dirty) return { state: "saved", label: c.statusSaved };
  if (stash.stashed === text) return { state: "stashed", label: c.statusStashed };
  return { state: "dirty", label: c.statusDirty };
}

export interface SourceEditorProps {
  initial: string;
  title?: string;
  /** 章眉小字（例如「第 十 二 章」），用于与阅读态一致的纸感页眉。 */
  kicker?: string;
  /** 进入编辑态时是否自动聚焦正文输入区（默认 true）。 */
  autoFocus?: boolean;
  /** 编辑条左侧的定位信息（例如“第 1 章”）；不传时显示 title。 */
  lead?: React.ReactNode;
  /** 编辑条下方的附加栏（例如头条的标题输入）。 */
  extra?: React.ReactNode;
  /** 编辑条右侧的附加动作（例如双栏参考开关）。 */
  editActions?: React.ReactNode;
  /** 纸面章标题行内可编辑配置（番茄长篇正文直接改章名）。 */
  titleEditable?: {
    value: string;
    placeholder?: string;
    onChange: (next: string) => void;
  };
  /** 附加栏自身是否已修改（如头条标题改动但正文未改）。 */
  extraDirty?: boolean;
  note?: string;
  hint?: string;
  draftKey: string;
  baseRevision: string;
  saveConfirm?: string;
  emptyConfirm?: string;
  position: React.MutableRefObject<number>;
  onSave: (
    text: string,
    baseRevision: string,
    opts?: { stayEditing?: boolean; allowEmpty?: boolean },
  ) => Promise<void>;
  onCancel: () => void;
  onStateChange?: (state: EditorGuardSnapshot | null) => void;
}

export function SourceEditor({
  initial,
  title,
  kicker,
  autoFocus = true,
  lead,
  extra,
  editActions,
  titleEditable,
  extraDirty = false,
  note,
  hint = "",
  draftKey,
  baseRevision,
  saveConfirm = "",
  emptyConfirm = "",
  position,
  onSave,
  onCancel,
  onStateChange,
}: SourceEditorProps) {
  const [text, setText] = useState(initial);
  const [savedText, setSavedText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);

  const root = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const backdrop = useRef<HTMLDivElement | null>(null);
  const surfaceRef = useRef<TextareaSurface | null>(null);

  const stash = useDraftStash(draftKey, savedText, text, baseRevision);
  const { find, matches, active, replaced, step, replaceCurrent, replaceAll } = useSourceFind(
    text,
    surfaceRef,
  );
  const { open: openFind, close: closeFind } = find;

  const dirty = text !== savedText || extraDirty;
  const latest = useRef({ saving, dirty, discard, hasOffer: !!stash.offer, findOpen: !!find.mode });
  latest.current = { saving, dirty, discard, hasOffer: !!stash.offer, findOpen: !!find.mode };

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

  useEffect(() => {
    onStateChange?.({ dirty, saving, discard: () => leaveRef.current() });
  }, [dirty, saving, onStateChange]);

  useEffect(() => () => onStateChange?.(null), [onStateChange]);

  useLayoutEffect(() => {
    if (field.current) {
      applyScrollRatio(field.current, position.current);
      if (autoFocus) field.current.focus({ preventScroll: true });
    }
  }, [position, autoFocus]);

  const save = async (opts?: { stayEditing?: boolean }) => {
    const stayEditing = Boolean(opts?.stayEditing);
    if (saving) return;
    if (!dirty) {
      if (!stayEditing) leaveRef.current();
      return;
    }
    if (saveConfirm && !(await confirmAction(saveConfirm))) return;
    const clearingBody = savedText.trim().length > 0 && text.trim().length === 0;
    if (clearingBody && emptyConfirm && !(await confirmAction(emptyConfirm))) return;
    setSaving(true);
    setError("");
    try {
      await onSave(text, stash.base || baseRevision, {
        stayEditing,
        ...(clearingBody ? { allowEmpty: true } : {}),
      });
      setSavedText(text);
      setDiscard(false);
      if (stayEditing) stash.markSaved(text);
      else stash.settle();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      const findMode = isShortcut(event, "f") ? "find" : isShortcut(event, "h") ? "replace" : "";
      if (!findMode || typingElsewhere(event, root.current)) return;
      event.preventDefault();
      openFind(findMode, selectionSeed(surfaceRef.current));
    };
    window.addEventListener("keydown", keyboard, true);
    return () => window.removeEventListener("keydown", keyboard, true);
  }, [openFind]);

  const escape = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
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

  const deferred = useDeferredValue(text);
  const count = useMemo(() => countNonWhitespaceChars(deferred), [deferred]);
  const status = statusOf({ dirty, saving, stash, text });
  const offer = stash.offer;

  return (
    <div className="wb-editor" data-testid="source-editor" ref={root} onKeyDown={escape}>
      <header className="wb-bar">
        <div className="wb-bar-lead">
          {lead ?? <strong className="wb-bar-title">{title || c.title}</strong>}
        </div>
        <div className="wb-bar-actions">
          <Button
            variant="ghost"
            size="sm"
            title={c.shortcuts}
            aria-keyshortcuts="Control+F Control+H"
            onClick={() => find.open("replace", selectionSeed(surfaceRef.current))}
          >
            <Icon name="search" size={14} />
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
            disabled={saving}
          >
            {discard ? c.discard : c.cancel}
          </Button>
          <Button
            variant="strong"
            size="sm"
            data-testid="source-editor-save"
            onClick={() => void save({ stayEditing: false })}
            disabled={saving}
          >
            {saving ? c.saving : c.save}
          </Button>
        </div>
      </header>
      {extra}
      {kicker ? (
        <div className="wb-editor-paper-head">
          <p className="wb-editor-paper-kicker">{kicker}</p>
          {titleEditable ? (
            <input
              type="text"
              className="wb-editor-paper-title-input"
              data-testid="chapter-title-input"
              aria-label={titleEditable.placeholder || title || c.title}
              placeholder={titleEditable.placeholder}
              value={titleEditable.value}
              onChange={(event) => titleEditable.onChange(event.target.value)}
            />
          ) : title ? (
            <h2 className="wb-editor-paper-title">{title}</h2>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="wb-editor-note">{note}</p> : null}
      {offer ? (
        <div className="wb-editor-offer" role="group" aria-label={c.draftOffer}>
          <span>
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
            variant="strong"
            onClick={() => {
              setText(stash.restore());
              setDiscard(false);
            }}
          >
            {c.restore}
          </Button>
          <Button size="sm" variant="ghost" onClick={stash.drop}>
            {c.discardDraft}
          </Button>
        </div>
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
        <p className="wb-editor-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="wb-source-field">
        <div ref={backdrop} className="wb-source-backdrop" aria-hidden="true" />
        <textarea
          ref={field}
          className="wb-source-text"
          data-testid="source-editor-input"
          aria-label={title || c.title}
          aria-keyshortcuts="Control+S Control+F Control+H Escape"
          value={text}
          spellCheck={false}
          onScroll={(event) => {
            const box = event.currentTarget;
            position.current = readScrollRatio(box);
            surfaceRef.current?.syncScroll();
          }}
          onChange={(event) => {
            setText(event.target.value);
            setDiscard(false);
          }}
        />
      </div>
      <footer className="wb-statusbar">
        <span
          className="wb-source-status"
          data-state={status.state}
          title={status.title}
          role="status"
        >
          {status.label}
        </span>
        <span className="wb-statusbar-item">{c.words(count)}</span>
        <span className="wb-statusbar-spacer" />
        <span className="wb-statusbar-item">{hint || c.hint}</span>
      </footer>
    </div>
  );
}
