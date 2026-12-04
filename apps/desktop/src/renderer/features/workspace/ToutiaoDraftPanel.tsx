import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Columns2, Ellipsis, Pen, Search, Send } from "lucide-react";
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
import { TOUTIAO_DELIVERED, statusChipTone, statusLabel } from "@zhizhang/ui/status";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import { ARTICLE_TRANSITIONS, type ArticleStatus } from "@zhizhang/toutiao/status";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import {
  Manuscript,
  SourceEditor,
  useReaderFind,
  useReadingPosition,
} from "@zhizhang/workbench/client";
import { articleDraftKey } from "@zhizhang/workbench/editor";
import { trackEditor } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { SelectionToolbar } from "./SelectionToolbar";
import { InlinePatchBanner } from "./InlinePatchBanner";
import { TextField } from "./TextField";

const ToutiaoSplitReference = lazy(() =>
  import("./SplitReferencePane").then((m) => ({ default: m.ToutiaoSplitReference })),
);

const set = desktopStore.set;

interface DraftState {
  status: "loading" | "ready" | "error";
  title: string;
  body: string;
  revision: string;
  file: string;
  error: string;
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
  onTransition: (to: ArticleStatus) => void;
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
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [savedTitle, setSavedTitle] = useState("");
  const editingRef = useRef(false);
  editingRef.current = editing;
  const guard = useRequestGuard(articleDir);
  const draftWrapRef = useRef<HTMLDivElement | null>(null);
  const readyText = draft.status === "ready" && !editing ? draft.body : null;
  const reading = useReadingPosition<HTMLDivElement>(readyText);
  const find = useReaderFind(reading.body, !editing && draft.status === "ready");
  const { setText: setFindText } = find;

  useEffect(() => {
    setFindText(draft.body);
  }, [draft.body, setFindText]);

  const load = useCallback(async () => {
    const isCurrent = guard();
    try {
      const value = await desktop.workbench("toutiao.draft.get", { articleDir });
      if (isCurrent()) setDraft({ status: "ready", error: "", ...value });
    } catch (error) {
      if (isCurrent()) {
        setDraft({
          ...EMPTY_DRAFT,
          status: "error",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }, [articleDir, guard]);

  useEffect(() => {
    setDraft(EMPTY_DRAFT);
    setEditing(false);
    void load();
  }, [articleDir, load]);

  const firstRev = useRef(true);
  useEffect(() => {
    if (firstRev.current) {
      firstRev.current = false;
      return;
    }
    if (!editingRef.current) void load();
  }, [revision, load]);

  const save = async (text: string, base: string, opts?: { stayEditing?: boolean }) => {
    const nextTitle = title.trim();
    const saved = await desktop.workbench("toutiao.draft.save", {
      articleDir,
      title: nextTitle || undefined,
      body: text,
      ...(base ? { revision: base } : {}),
    });
    setDraft((cur) => ({
      ...cur,
      title: nextTitle,
      body: opts?.stayEditing ? text : text.trim(),
      revision: saved.revision,
    }));
    setSavedTitle(nextTitle);
    if (!opts?.stayEditing) setEditing(false);
  };

  const status = row.status;
  const transitions = nextStatuses(status);
  const canDeliver = ARTICLE_TRANSITIONS[status].includes(TOUTIAO_DELIVERED);
  const primaryTransition = !canDeliver ? transitions[0] : undefined;
  const overflowTransitions = primaryTransition ? transitions.slice(1) : transitions;
  const shownTitle = draft.title || row.title || row.id;
  const words = draft.body.replace(/\s+/g, "").length;
  const moreItems: MenuItem[] = [
    ...overflowTransitions.map((to) => ({
      id: `to-${to}`,
      label: C.toutiao.moveTo(statusLabel("toutiao", to)),
      disabled: readonly || busy,
      onSelect: () => onTransition(to),
    })),
    ...(overflowTransitions.length ? [{ id: "sep", label: "", separator: true }] : []),
    {
      id: "split-ref",
      label: (
        <span className="zz-menu__icon-label" data-testid="toggle-split-ref">
          <Columns2 size={14} aria-hidden="true" />
          {splitRefOpen ? C.split.close : C.split.toggle}
        </span>
      ),
      onSelect: () => set({ splitRefOpen: !splitRefOpen }),
    },
  ];
  const actions = (
    <>
      <div className="wb-bar-more zz-menu-root">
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
      {primaryTransition ? (
        <Button
          size="sm"
          variant="primary"
          data-testid="article-transition"
          data-to={primaryTransition}
          disabled={readonly || busy}
          onClick={() => onTransition(primaryTransition)}
        >
          {C.toutiao.moveTo(statusLabel("toutiao", primaryTransition))}
        </Button>
      ) : null}
      {canDeliver ? (
        <Button
          size="sm"
          variant="decide"
          data-testid="article-deliver"
          disabled={readonly || busy || !draft.body}
          onClick={() => onDeliver(shownTitle, draft.body, draft.revision || undefined)}
        >
          <Send size={14} aria-hidden="true" />
          {COPY["toutiao.action.deliver"]}
        </Button>
      ) : null}
    </>
  );
  const lead = (
    <>
      <span className="wb-bar-ordinal">{C.toutiao.draft}</span>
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
            <div className="wb-reader-body" tabIndex={0}>
              <div className="wb-manuscript">
                <Skeleton lines={8} />
              </div>
            </div>
          ) : draft.status === "error" ? (
            <Empty title={C.toutiao.draftFailed} description={draft.error} />
          ) : editing ? (
            <div className="zz-draft__editor wb-sheet--article" data-testid="draft-editor">
              <SourceEditor
                extra={
                  <div className="zz-draft__title-field">
                    <TextField
                      label={C.toutiao.draftTitle}
                      value={title}
                      onChange={setTitle}
                      testId="draft-title"
                      hint={C.split.titleChars(title.trim().length)}
                    />
                  </div>
                }
                initial={draft.body}
                extraDirty={title.trim() !== savedTitle.trim()}
                editActions={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={splitRefOpen ? C.split.close : C.split.toggle}
                    pressed={splitRefOpen}
                    icon={<Columns2 size={15} />}
                    onClick={() => set({ splitRefOpen: !splitRefOpen })}
                  />
                }
                title={C.toutiao.draft}
                lead={lead}
                draftKey={articleDraftKey({ root: articleDir, id: row.id })}
                baseRevision={draft.revision}
                position={reading.position}
                onSave={save}
                onCancel={() => {
                  reading.leave();
                  setEditing(false);
                }}
                onStateChange={trackEditor}
              />
            </div>
          ) : (
            <div className="wb-reader wb-sheet--article">
              <header className="wb-bar">
                <div className="wb-bar-lead">{lead}</div>
                <div className="wb-bar-actions">
                  <IconButton
                    size="sm"
                    label={W.reader.find}
                    title={W.reader.findHint}
                    aria-keyshortcuts="Control+F"
                    data-testid="draft-find"
                    disabled={draft.status !== "ready"}
                    icon={<Search size={16} />}
                    onClick={() => find.find.open("find")}
                  />
                  <Button
                    size="sm"
                    data-testid="draft-edit"
                    disabled={readonly || status === TOUTIAO_DELIVERED}
                    title={
                      status === TOUTIAO_DELIVERED ? C.toutiao.deliveredReadonlyHint : undefined
                    }
                    onClick={() => {
                      reading.enter();
                      const initialTitle = draft.title || row.title;
                      setTitle(initialTitle);
                      setSavedTitle(initialTitle);
                      setEditing(true);
                    }}
                  >
                    <Pen size={14} aria-hidden="true" />
                    {draft.file ? C.toutiao.editDraft : C.toutiao.writeDraft}
                  </Button>
                  <span className="zz-bar-divider" aria-hidden="true" />
                  {actions}
                </div>
              </header>
              {find.bar}
              {progress}
              <InlinePatchBanner
                target={{ mode: "toutiao", path: articleDir }}
                docId={row.id}
                docTitle={shownTitle}
                docBody={draft.body}
                docRevision={draft.revision}
                docReady={draft.status === "ready"}
                editing={editing}
                readonly={readonly || status === TOUTIAO_DELIVERED}
                onSaveDoc={async (nextBody, base) => {
                  const saved = await desktop.workbench("toutiao.draft.save", {
                    articleDir,
                    title: shownTitle || undefined,
                    body: nextBody,
                    ...(base ? { revision: base } : {}),
                  });
                  setDraft((cur) => ({
                    ...cur,
                    body: nextBody.trim(),
                    revision: saved.revision,
                  }));
                }}
              />
              <div
                className="wb-reader-body"
                ref={reading.body}
                tabIndex={0}
                data-testid="draft-body"
                onDoubleClick={(event) => {
                  if (readonly || status === TOUTIAO_DELIVERED) return;
                  if (event.target instanceof Element && event.target.closest("button, a, input")) {
                    return;
                  }
                  reading.enter();
                  const initialTitle = draft.title || row.title;
                  setTitle(initialTitle);
                  setSavedTitle(initialTitle);
                  setEditing(true);
                }}
              >
                <Manuscript
                  text={draft.body}
                  title={shownTitle}
                  emptyText={C.toutiao.draftEmpty}
                  query={find.find.mode ? find.find.query : ""}
                  matchCase={find.find.matchCase}
                  activeMatch={find.active}
                />
              </div>
              <footer className="wb-statusbar">
                <span className="wb-statusbar-item">{W.editor.words(words)}</span>
                {shownTitle ? (
                  <span className="wb-statusbar-item">{C.split.titleChars(shownTitle.length)}</span>
                ) : null}
              </footer>
            </div>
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
