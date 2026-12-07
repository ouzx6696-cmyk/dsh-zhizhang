import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Plus, Save, Trash2 } from "lucide-react";
import { DESKTOP_COPY, WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { TechniqueCardView } from "../../../shared/contract/index.js";
import { askConfirm } from "../../state/confirm";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { TechniqueCardForm } from "./TechniqueCardForm";
import {
  cardInjectionTier,
  createEmptyTechniqueCard,
  normalizeTechniqueCard,
  techniqueCardToMarkdown,
} from "./technique-markdown";

const Markdown = lazy(() => import("@zhizhang/ui/markdown").then((m) => ({ default: m.Markdown })));
const C = DESKTOP_COPY;
const E = C.techniqueEditor;
const W = C.warehouse;

type ViewMode = "edit" | "split" | "preview";
const NEW_SOURCE_ID = "__new__";
const VIEW_MODES: ReadonlyArray<readonly [ViewMode, string]> = [
  ["edit", W.modeEdit],
  ["split", W.modeSplit],
  ["preview", W.modePreview],
];

type SourceRow = { id: string; title: string; cardCount: number; builtin?: boolean };

const starterDraft = (): TechniqueCardView =>
  createEmptyTechniqueCard(0, { title: E.newCardTitle, category: E.newCardCategory });

/** 交互式拆书技法编辑器：左侧直观配置结构层级/步骤/防抄袭红线，右侧实时 Markdown 渲染逻辑结构。 */
export function TechniqueEditorPanel({
  initialSourceId = "",
  initialCardId = "",
}: {
  initialSourceId?: string;
  initialCardId?: string;
}) {
  const libraryRoot = useDesktop((s) => s.workspace?.roots.library ?? "");
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const revision = useDesktop((s) => s.revisions.library);

  const [sources, setSources] = useState<SourceRow[]>([]);
  const [sourceId, setSourceId] = useState(initialSourceId);
  const [cards, setCards] = useState<TechniqueCardView[]>([]);
  const [selectedCardId, setSelectedCardId] = useState(initialCardId);
  const selectedCardIdRef = useRef(selectedCardId);
  selectedCardIdRef.current = selectedCardId;
  const [draft, setDraft] = useState<TechniqueCardView>(starterDraft);
  const [dirty, setDirty] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (initialSourceId) setSourceId(initialSourceId);
  }, [initialSourceId]);

  useEffect(() => {
    if (!initialCardId) return;
    selectedCardIdRef.current = initialCardId;
    setSelectedCardId(initialCardId);
  }, [initialCardId]);

  const sourceGuard = useRequestGuard(libraryRoot);

  const loadSources = useCallback(async () => {
    if (!libraryRoot) return;
    const isCurrent = sourceGuard();
    try {
      const res = await desktop.workbench("library.list", { libraryRoot });
      if (!isCurrent()) return;
      setSources(res.sources);
      setSourceId((prev) => {
        if (prev === NEW_SOURCE_ID || (prev && res.sources.some((s) => s.id === prev))) return prev;
        return (res.sources.find((s) => !s.builtin) ?? res.sources[0])?.id ?? "";
      });
    } catch (err) {
      if (isCurrent()) notifyError(err);
    }
  }, [libraryRoot, sourceGuard]);

  useEffect(() => {
    void loadSources();
  }, [loadSources, revision]);

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const cardGuard = useRequestGuard(sourceId);

  const loadCards = useCallback(async () => {
    if (!libraryRoot || !sourceId || sourceId === NEW_SOURCE_ID) {
      setCards([]);
      return;
    }
    const isCurrent = cardGuard();
    try {
      const res = await desktop.workbench("library.cards", { libraryRoot, sourceId });
      if (!isCurrent()) return;
      setCards(res.cards);
      if (dirtyRef.current) return;
      if (res.cards.length > 0) {
        const picked = res.cards.find((c) => c.id === selectedCardIdRef.current) ?? res.cards[0];
        selectedCardIdRef.current = picked.id;
        setSelectedCardId(picked.id);
        setDraft(picked);
        setDirty(false);
      } else {
        const fresh = starterDraft();
        selectedCardIdRef.current = fresh.id;
        setSelectedCardId(fresh.id);
        setDraft(fresh);
        setDirty(false);
      }
    } catch (err) {
      if (isCurrent()) notifyError(err);
    }
  }, [libraryRoot, sourceId, cardGuard]);

  useEffect(() => {
    void loadCards();
  }, [loadCards, revision]);

  const confirmDiscard = async () => !dirty || (await askConfirm(WORKBENCH_COPY.editor.leave));

  const selectCard = async (id: string) => {
    const found = cards.find((c) => c.id === id);
    if (!found || found.id === selectedCardId || !(await confirmDiscard())) return;
    setSelectedCardId(found.id);
    setDraft(found);
    setDirty(false);
  };

  const patchDraft = (patch: Partial<TechniqueCardView>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const isBuiltinSource = Boolean(sources.find((s) => s.id === sourceId)?.builtin);
  const createNewCard = async () => {
    if (readonly || !(await confirmDiscard())) return;
    if (isBuiltinSource || !sourceId) setSourceId(NEW_SOURCE_ID);
    const fresh = createEmptyTechniqueCard(isBuiltinSource ? 0 : cards.length, {
      title: E.newCardTitle,
      category: E.newCardCategory,
    });
    selectedCardIdRef.current = fresh.id;
    setSelectedCardId(fresh.id);
    setDraft(fresh);
    setDirty(true);
  };

  const markdown = useMemo(
    () =>
      techniqueCardToMarkdown(draft, {
        layerLabel: W.layerLabel,
        dimensionLabel: W.dimensionLabel,
        quoteStatusLabel: W.quoteStatusLabel,
        tierL2: E.tierL2,
        tierL6: E.tierL6,
        metaTier: E.markdownMetaTier,
        metaLayer: E.markdownMetaLayer,
        metaDimension: E.markdownMetaDimension,
        metaQuote: E.markdownMetaQuote,
        secPattern: E.markdownSecPattern,
        secSteps: E.markdownSecSteps,
        secTransfer: E.markdownSecTransfer,
        secGuard: E.markdownSecGuard,
        secExample: E.markdownSecExample,
        fieldEmotionArc: W.fieldEmotionArc,
        fieldReaderWant: E.labelReaderWant,
        fieldDramaticUnit: E.labelDramaticUnit,
        fieldTransfer: W.fieldTransfer,
        fieldUsage: W.fieldUsage,
        fieldFailWhen: W.fieldFailWhen,
        fieldMustNotCopy: W.fieldMustNotCopy,
        fieldBannedDiction: E.labelBannedDiction,
      }),
    [draft],
  );

  const saveCard = async () => {
    if (!libraryRoot || !draft.title.trim() || !draft.pattern.trim()) return;
    setBusy("save");
    try {
      let targetSource = sourceId;
      if (!targetSource || targetSource === NEW_SOURCE_ID) {
        targetSource = "custom-techniques";
        await desktop.workbench("library.import", {
          libraryRoot,
          id: targetSource,
          title: E.newCardTitle,
          content: draft.example.trim() || draft.pattern.trim(),
        });
        setSourceId(targetSource);
      }
      const normalized = normalizeTechniqueCard(draft, E.newCardCategory);
      const exists = cards.some((c) => c.id === normalized.id);
      const nextList = exists
        ? cards.map((c) => (c.id === normalized.id ? normalized : c))
        : [...cards, normalized];
      const saved = await desktop.workbench("library.cards.save", {
        libraryRoot,
        sourceId: targetSource,
        cards: nextList,
      });
      setCards(saved.cards);
      const updated = saved.cards.find((c) => c.id === normalized.id) ?? normalized;
      setDraft(updated);
      setSelectedCardId(updated.id);
      setDirty(false);
      notify({ tone: "success", text: E.savedCard });
      await loadSources();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const deleteCard = async () => {
    if (!libraryRoot || !sourceId || !cards.some((c) => c.id === draft.id)) return;
    if (!(await askConfirm(E.deleteConfirm))) return;
    setBusy("delete");
    try {
      const remaining = cards.filter((c) => c.id !== draft.id);
      const saved = await desktop.workbench("library.cards.save", {
        libraryRoot,
        sourceId,
        cards: remaining,
      });
      setCards(saved.cards);
      const next = saved.cards[0] ?? starterDraft();
      setDraft(next);
      setSelectedCardId(next.id);
      setDirty(false);
      await loadSources();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const copyMarkdown = async () => {
    if (!navigator.clipboard?.writeText) {
      notify({ tone: "warning", text: C.topbar.copyFailed });
      return;
    }
    try {
      await navigator.clipboard.writeText(markdown);
      notify({ tone: "success", text: E.copiedMarkdown });
    } catch (err) {
      notifyError(err);
    }
  };

  const tier = cardInjectionTier(draft.layer);
  const isReadonly = readonly || isBuiltinSource;
  const canSave =
    !isReadonly && busy === "" && draft.title.trim().length > 0 && draft.pattern.trim().length > 0;

  return (
    <div className="zz-tech-editor" data-testid="technique-editor">
      <div className="zz-tech-editor__toolbar">
        <div className="zz-tech-editor__pickers">
          {sources.length > 0 ? (
            <label className="zz-tech-editor__picker">
              <span>{E.selectSource}</span>
              <select
                className="zz-input zz-tech-editor__select"
                value={sourceId}
                data-testid="editor-source-select"
                onChange={(e) => {
                  const next = e.target.value;
                  void confirmDiscard().then((ok) => {
                    if (ok) {
                      setSourceId(next);
                      setSelectedCardId("");
                    }
                  });
                }}
              >
                {sources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.title} ({src.cardCount})
                  </option>
                ))}
                {!readonly ? <option value={NEW_SOURCE_ID}>{E.newCustomSource}</option> : null}
              </select>
            </label>
          ) : null}

          {cards.length > 0 ? (
            <label className="zz-tech-editor__picker">
              <span>{E.selectCard}</span>
              <select
                className="zz-input zz-tech-editor__select"
                value={selectedCardId}
                data-testid="editor-card-select"
                onChange={(e) => void selectCard(e.target.value)}
              >
                {cards.map((card) => (
                  <option key={card.id} value={card.id}>
                    {card.title}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <Button
            size="sm"
            variant="ghost"
            disabled={readonly}
            data-testid="editor-new-card"
            onClick={() => void createNewCard()}
          >
            <Plus size={13} aria-hidden="true" />
            {W.newCard}
          </Button>
        </div>

        <div className="zz-tech-editor__actions">
          <div className="zz-filter-bar" role="group" aria-label={E.previewTitle}>
            {VIEW_MODES.map(([modeId, label]) => (
              <button
                key={modeId}
                type="button"
                className="zz-filter-btn"
                aria-pressed={viewMode === modeId}
                data-testid={`editor-mode-${modeId}`}
                onClick={() => setViewMode(modeId)}
              >
                {label}
              </button>
            ))}
          </div>

          <Button size="sm" variant="ghost" onClick={() => void copyMarkdown()}>
            <Copy size={13} aria-hidden="true" />
            {E.copyMarkdown}
          </Button>
          {cards.some((c) => c.id === draft.id) ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={isReadonly || busy !== ""}
              onClick={() => void deleteCard()}
            >
              <Trash2 size={13} aria-hidden="true" />
              {E.deleteCard}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="primary"
            loading={busy === "save"}
            disabled={!canSave}
            data-testid="editor-save-card"
            onClick={() => void saveCard()}
          >
            <Save size={13} aria-hidden="true" />
            {E.saveCard}
          </Button>
        </div>
      </div>

      <div className="zz-tech-editor__tier" data-tier={tier}>
        <strong>{tier === "l2-craft" ? E.tierL2 : E.tierL6}</strong>
        {isBuiltinSource ? <span className="zz-meta-tag">{W.builtinBadge}</span> : null}
        {dirty ? <span className="zz-tech-editor__dirty">{E.unsavedTag}</span> : null}
      </div>

      <div className="zz-tech-editor__panes" data-mode={viewMode}>
        {viewMode !== "preview" ? (
          <TechniqueCardForm draft={draft} readonly={isReadonly} onPatch={patchDraft} />
        ) : null}

        {viewMode !== "edit" ? (
          <aside className="zz-tech-editor__preview" aria-label={E.previewTitle}>
            <header className="zz-tech-editor__preview-head">
              <strong>{E.previewTitle}</strong>
              <span className="zz-muted">{draft.id}</span>
            </header>
            <div className="zz-tech-editor__preview-body">
              <div className="zz-md-preview" data-testid="markdown-preview">
                <Suspense fallback={<pre className="zz-md-preview__fallback">{markdown}</pre>}>
                  <Markdown text={markdown} />
                </Suspense>
              </div>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
