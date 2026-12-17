import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Ellipsis, Pen, Send } from "lucide-react";
import { COPY, DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import {
  Button,
  Empty,
  IconButton,
  Menu,
  Skeleton,
  StatusChip,
  type MenuItem,
} from "@zhizhang/ui/primitives";
import {
  TOUTIAO_DELIVERED,
  TOUTIAO_PUBLISHED,
  isToutiaoLocked,
  statusChipTone,
  statusLabel,
} from "@zhizhang/ui/status";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import { ARTICLE_TRANSITIONS, type ArticleStatus } from "@zhizhang/toutiao/status";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import { articleDraftKey } from "../writing/editor";
import { askConfirm } from "../../state/confirm";
import { run } from "../../format";
import { trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { isEditorPending, type EditorGuardSnapshot } from "../writing/guard";
import { countNonWhitespaceChars, ManuscriptPane } from "../writing/ManuscriptPane";
import { useReadingPosition } from "../writing/reading-position";
import { SourceEditor } from "../writing/SourceEditor";
import { SelectionToolbar } from "./SelectionToolbar";
import { InlinePatchBanner } from "./InlinePatchBanner";
import { TextField } from "./TextField";

const ToutiaoSplitReference = lazy(() =>
  import("./SplitReferencePane").then((m) => ({ default: m.ToutiaoSplitReference })),
);

interface DraftState {
  status: "loading" | "ready" | "error";
  title: string;
  body: string;
  revision: string;
  file: string;
  error: string;
  choices?: Array<{ file: string; digest: string; preview: string }>;
}

const EMPTY_DRAFT: DraftState = {
  status: "loading",
  title: "",
  body: "",
  revision: "",
  file: "",
  error: "",
};

/** 当前状态允许的下一步（不含交稿：交稿走“生成交稿单”，带固定末句与质检门禁）。 */
export function nextStatuses(status: ArticleStatus): ArticleStatus[] {
  return ARTICLE_TRANSITIONS[status].filter((to) => to !== TOUTIAO_DELIVERED);
}

export interface DraftPanelProps {
  articleDir: string;
  row: ArticleRowView;
  readonly: boolean;
  revision: number;
  onTransition: (to: ArticleStatus, revision: string) => void;
  onDeliver: (title: string, body: string, expectedRevision?: string) => void;
  busy: boolean;
  progress?: React.ReactNode;
}

export function ToutiaoDraftPanel({
  articleDir,
  row,
  readonly,
  revision,
  onTransition,
  onDeliver,
  busy,
  progress,
}: DraftPanelProps) {
  const splitRefOpen = useDesktop((s) => s.splitRefOpen);
  const [moreOpen, setMoreOpen] = useState(false);
  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(true);
  const [title, setTitle] = useState("");
  const [savedTitle, setSavedTitle] = useState("");
  const [editorDirty, setEditorDirty] = useState(false);
  const editorDirtyRef = useRef(false);
  const [explicitEnter, setExplicitEnter] = useState(false);
  const lastTitleKeyRef = useRef("");
  const guard = useRequestGuard(articleDir);
  const draftWrapRef = useRef<HTMLDivElement | null>(null);
  const status = row.status;
  const locked = isToutiaoLocked(status);
  const isEditing = editing && !readonly && !locked && draft.status === "ready";
  const readyText = draft.status === "ready" && !isEditing ? draft.body : null;
  const reading = useReadingPosition<HTMLDivElement>(readyText);

  const handleEditState = useCallback((snapshot: EditorGuardSnapshot | null) => {
    const nextDirty = isEditorPending(snapshot);
    editorDirtyRef.current = nextDirty;
    setEditorDirty(nextDirty);
    trackEditor(snapshot);
  }, []);

  const load = useCallback(async () => {
    const isCurrent = guard();
    try {
      const value = await desktop.workbench("toutiao.draft.get", { articleDir });
      if (isCurrent()) setDraft({ status: "ready", error: "", ...value });
    } catch (error) {
      if (!isCurrent()) return;
      const choices = await desktop
        .workbench("toutiao.draft.choices", { articleDir })
        .catch(() => []);
      if (isCurrent()) {
        setDraft({
          ...EMPTY_DRAFT,
          status: "error",
          choices,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, [articleDir, guard]);

  useEffect(() => {
    setDraft(EMPTY_DRAFT);
    setEditing(true);
    lastTitleKeyRef.current = "";
    void load();
  }, [articleDir, load]);

  const titleRef = useRef(title);
  titleRef.current = title;
  const savedTitleRef = useRef(savedTitle);
  savedTitleRef.current = savedTitle;

  useEffect(() => {
    if (draft.status !== "ready") return;
    const nextInitial = draft.title || row.title;
    if (lastTitleKeyRef.current !== articleDir) {
      lastTitleKeyRef.current = articleDir;
      setTitle(nextInitial);
      setSavedTitle(nextInitial);
      return;
    }
    if (
      nextInitial !== savedTitleRef.current &&
      titleRef.current.trim() === savedTitleRef.current.trim()
    ) {
      setTitle(nextInitial);
      setSavedTitle(nextInitial);
    }
  }, [draft.status, draft.title, row.title, articleDir]);

  const firstRev = useRef(true);
  useEffect(() => {
    if (firstRev.current) {
      firstRev.current = false;
      return;
    }
    if (!editorDirtyRef.current) void load();
  }, [revision, load]);

  const save = async (text: string, base: string, opts?: { stayEditing?: boolean }) => {
    const nextTitle = title.trim();
    const saved = await desktop.workbench("toutiao.draft.save", {
      articleDir,
      title: nextTitle || undefined,
      body: text,
      revision: base,
    });
    setDraft((cur) => ({
      ...cur,
      title: nextTitle,
      body: opts?.stayEditing ? text : text.trim(),
      revision: saved.revision,
    }));

    setSavedTitle(nextTitle);
    if (!opts?.stayEditing) setEditing(false);
    return saved.revision;
  };

  const transitions = nextStatuses(status);
  const canDeliver = ARTICLE_TRANSITIONS[status].includes(TOUTIAO_DELIVERED);
  const primaryTransition = !canDeliver ? transitions[0] : undefined;
  const overflowTransitions = primaryTransition ? transitions.slice(1) : transitions;
  const shownTitle = draft.title || row.title || row.id;
  const words = countNonWhitespaceChars(draft.body);
  const enterEdit = () => {
    if (readonly || locked) return;
    reading.enter();
    const initialTitle = draft.title || row.title;
    setTitle(initialTitle);
    setSavedTitle(initialTitle);
    setExplicitEnter(true);
    setEditing(true);
  };
  const draftBlocked =
    draft.status !== "ready" ||
    !draft.body.trim() ||
    !draft.revision ||
    (isEditing && (editorDirty || title.trim() !== savedTitle.trim()));
  const transitionBlocked = (to: ArticleStatus) =>
    readonly ||
    busy ||
    draft.status !== "ready" ||
    editorDirty ||
    (ARTICLE_TRANSITIONS[to].includes(TOUTIAO_DELIVERED) && draftBlocked);
  const triggerTransition = (to: ArticleStatus) => {
    if (to === TOUTIAO_PUBLISHED) {
      void run(async () => {
        if (!(await askConfirm(C.toutiao.publishConfirm))) return;
        onTransition(to, draft.revision);
      });
      return;
    }
    onTransition(to, draft.revision);
  };
  const moreItems: MenuItem[] = overflowTransitions.map((to) => ({
    id: `to-${to}`,
    label: C.toutiao.moveTo(statusLabel("toutiao", to)),
    disabled: transitionBlocked(to),
    onSelect: () => triggerTransition(to),
  }));
  const hasActions = moreItems.length > 0 || Boolean(primaryTransition) || canDeliver;
  const actions = hasActions ? (
    <>
      {moreItems.length > 0 ? (
        <div className="zz-bar-more zz-menu-root">
          <IconButton
            size="sm"
            label={C.toutiao.more}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            data-testid="article-more"
            icon={<Ellipsis size={16} />}
            onClick={() => setMoreOpen((v) => !v)}
          />
          {moreOpen ? (
            <Menu
              label={C.toutiao.more}
              items={moreItems}
              className="zz-menu--end"
              onClose={() => setMoreOpen(false)}
            />
          ) : null}
        </div>
      ) : null}
      {primaryTransition ? (
        <Button
          size="sm"
          variant="primary"
          data-testid="article-transition"
          data-to={primaryTransition}
          disabled={transitionBlocked(primaryTransition)}
          onClick={() => triggerTransition(primaryTransition)}
        >
          {C.toutiao.moveTo(statusLabel("toutiao", primaryTransition))}
        </Button>
      ) : null}
      {canDeliver ? (
        <Button
          size="sm"
          variant="decide"
          data-testid="article-deliver"
          disabled={readonly || busy || draftBlocked}
          onClick={() => onDeliver(shownTitle, draft.body, draft.revision || undefined)}
        >
          <Send size={14} aria-hidden="true" />
          {COPY["toutiao.action.deliver"]}
        </Button>
      ) : null}
    </>
  ) : null;
  const lead = (
    <>
      <span className="zz-bar-ordinal">{C.toutiao.draft}</span>
      <StatusChip tone={statusChipTone("toutiao", status)} label={statusLabel("toutiao", status)} />
      <span className="zz-hidden-value" data-testid="article-status">
        {status}
      </span>
    </>
  );
  return (
    <div className="zz-writing-split" data-split={splitRefOpen ? "on" : "off"} ref={draftWrapRef}>
      <div className="zz-writing-split__main">
        <section className="zz-draft" data-testid="draft-panel" aria-label={C.toutiao.draft}>
          {draft.status === "loading" ? (
            <div className="zz-reader-body" tabIndex={0}>
              <div className="zz-manuscript">
                <Skeleton lines={8} />
              </div>
            </div>
          ) : draft.status === "error" ? (
            draft.choices?.length ? (
              <div className="zz-reader-body" tabIndex={0}>
                <div className="zz-manuscript">
                  <h2>{C.toutiao.legacyTitle}</h2>
                  <p>{draft.error}</p>
                  <p>{C.toutiao.legacyHint}</p>
                  {draft.choices.map(({ file, digest, preview }) => (
                    <section key={file}>
                      <strong>{file}</strong>
                      <p>{preview}</p>
                      <Button
                        disabled={readonly || busy}
                        onClick={() =>
                          run(async () => {
                            if (!(await askConfirm(C.toutiao.legacyConfirm(file)))) return;
                            await desktop.workbench("toutiao.draft.select", {
                              articleDir,
                              file,
                              digest,
                            });
                            await load();
                          })
                        }
                      >
                        {C.toutiao.legacyChoose(file)}
                      </Button>
                    </section>
                  ))}
                </div>
              </div>
            ) : (
              <Empty title={C.toutiao.draftFailed} description={draft.error} />
            )
          ) : isEditing ? (
            <div className="zz-draft__editor zz-sheet--article" data-testid="draft-editor">
              {progress}
              <InlinePatchBanner
                target={{ mode: "toutiao", path: articleDir }}
                docId={row.id}
                docTitle={shownTitle}
                docBody={draft.body}
                docRevision={draft.revision}
                docReady={draft.status === "ready"}
                dirty={editorDirty}
                readonly={readonly}
                onSaveDoc={async (nextBody, base) => {
                  const saved = await desktop.workbench("toutiao.draft.save", {
                    articleDir,
                    title: shownTitle || undefined,
                    body: nextBody,
                    revision: base,
                  });
                  setDraft((cur) => ({
                    ...cur,
                    body: nextBody,
                    revision: saved.revision,
                  }));
                  return saved.revision;
                }}
              />
              <SourceEditor
                key={articleDraftKey({ root: articleDir, id: row.id })}
                autoFocus={explicitEnter}
                extra={(locked) => (
                  <div className="zz-draft__title-field">
                    <TextField
                      disabled={locked}
                      label={C.toutiao.draftTitle}
                      value={title}
                      onChange={setTitle}
                      testId="draft-title"
                      hint={C.split.titleChars(title.trim().length)}
                    />
                  </div>
                )}
                initial={draft.body}
                draftTitle={{
                  value: title,
                  saved:
                    lastTitleKeyRef.current === articleDir ? savedTitle : draft.title || row.title,
                  restore: setTitle,
                }}
                extraDirty={title.trim() !== savedTitle.trim()}
                editActions={actions}
                title={C.toutiao.draft}
                lead={lead}
                draftKey={articleDraftKey({ root: articleDir, id: row.id })}
                baseRevision={draft.revision}
                position={reading.position}
                onSave={save}
                onCancel={() => {
                  reading.leave();
                  setExplicitEnter(false);
                  setEditing(false);
                }}
                onStateChange={handleEditState}
              />
            </div>
          ) : (
            <ManuscriptPane
              className="zz-sheet--article"
              findTestId="draft-find"
              bodyTestId="draft-body"
              lead={lead}
              editTrigger={
                <Button
                  size="xs"
                  variant="ghost"
                  data-testid="draft-edit"
                  disabled={readonly || locked}
                  title={
                    status === TOUTIAO_PUBLISHED
                      ? C.toutiao.publishedReadonlyHint
                      : status === TOUTIAO_DELIVERED
                        ? C.toutiao.deliveredReadonlyHint
                        : undefined
                  }
                  onClick={enterEdit}
                >
                  <Pen size={13} aria-hidden="true" />
                  {draft.file ? C.toutiao.editDraft : C.toutiao.writeDraft}
                </Button>
              }
              actions={actions}
              banner={
                <>
                  {progress}
                  <InlinePatchBanner
                    target={{ mode: "toutiao", path: articleDir }}
                    docId={row.id}
                    docTitle={shownTitle}
                    docBody={draft.body}
                    docRevision={draft.revision}
                    docReady={draft.status === "ready"}
                    dirty={editorDirty}
                    readonly={readonly || locked}
                    onSaveDoc={async (nextBody, base) => {
                      const saved = await desktop.workbench("toutiao.draft.save", {
                        articleDir,
                        title: shownTitle || undefined,
                        body: nextBody,
                        revision: base,
                      });
                      setDraft((cur) => ({
                        ...cur,
                        body: nextBody.trim(),
                        revision: saved.revision,
                      }));
                      return saved.revision;
                    }}
                  />
                </>
              }
              reading={reading}
              ready={!isEditing && draft.status === "ready"}
              text={draft.body}
              title={shownTitle}
              emptyText={C.toutiao.draftEmpty}
              onDoubleClick={enterEdit}
              footer={
                <>
                  <span className="zz-statusbar-item">{W.editor.words(words)}</span>
                  {shownTitle ? (
                    <span className="zz-statusbar-item">
                      {C.split.titleChars(shownTitle.length)}
                    </span>
                  ) : null}
                </>
              }
            />
          )}
        </section>
      </div>
      {splitRefOpen ? (
        <Suspense fallback={null}>
          <ToutiaoSplitReference
            articleDir={articleDir}
            row={row}
            draftTitle={editing ? title : shownTitle}
            readonly={readonly}
          />
        </Suspense>
      ) : null}
      <SelectionToolbar containerRef={draftWrapRef} />
    </div>
  );
}
