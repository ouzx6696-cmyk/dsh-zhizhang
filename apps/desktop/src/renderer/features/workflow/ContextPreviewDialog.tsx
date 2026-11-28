import React, { useCallback, useEffect, useState } from "react";
import { Lock, RefreshCw } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog, Notice, Skeleton } from "@zhizhang/ui/primitives";
import type { ContextPreviewResult, WritingBrief } from "@zhizhang/fanqie";
import { desktop } from "../../state/desktop";
import { errorText } from "../../format";

const C = DESKTOP_COPY;

export function ContextPreviewDialog({
  work,
  chapterId,
  note,
  continueFromExisting,
  previousCandidateId,
  brief,
  onClose,
}: {
  work: string;
  chapterId: string;
  note?: string;
  continueFromExisting?: boolean;
  previousCandidateId?: string;
  brief?: Partial<WritingBrief>;
  onClose: () => void;
}) {
  const [data, setData] = useState<ContextPreviewResult | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await desktop.workbench("fanqie.context.preview", {
        work,
        chapterId,
        ...(note?.trim() ? { note: note.trim() } : {}),
        ...(continueFromExisting ? { continueFromExisting: true } : {}),
        ...(previousCandidateId ? { previousCandidateId } : {}),
        ...(brief ? { brief } : {}),
      });
      setData(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [work, chapterId, note, continueFromExisting, previousCandidateId, brief]);

  useEffect(() => {
    void load();
  }, [load]);

  const diag = data?.diagnostics;
  const prefixLayers = diag?.layers.filter((l) => l.zone === "prefix") ?? [];
  const suffixLayers = diag?.layers.filter((l) => l.zone === "suffix") ?? [];
  const pct = diag ? Math.round(diag.utilization * 100) : 0;
  const prefixRatio =
    diag && diag.budget > 0
      ? Math.min(100, Math.round((diag.prefixTokens / diag.budget) * 100))
      : 0;
  const suffixRatio =
    diag && diag.budget > 0
      ? Math.min(100 - prefixRatio, Math.round((diag.suffixTokens / diag.budget) * 100))
      : 0;

  return (
    <Dialog
      title={C.contextInspector.title}
      closeLabel={COPY.close}
      size="lg"
      testId="context-preview-dialog"
      onClose={onClose}
      footer={
        <>
          <Button size="sm" variant="ghost" loading={loading} onClick={() => void load()}>
            <RefreshCw size={13} aria-hidden="true" />
            {C.contextInspector.refresh}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {COPY.close}
          </Button>
        </>
      }
    >
      <p className="zz-muted zz-ctx-sub">{C.contextInspector.subtitle}</p>
      {error ? (
        <Notice tone="bad" message={error} />
      ) : loading && !data ? (
        <Skeleton lines={8} />
      ) : data && diag ? (
        <div className="zz-ctx-inspector" data-testid="context-preview-body">
          <div className="zz-ctx-summary">
            <div className="zz-ctx-summary__row">
              <strong>
                {data.title} · {C.contextInspector.outlineSourceLabel(data.outlineSource)}
              </strong>
              <span className="zz-tabular">
                {C.contextInspector.budgetUsage(diag.estimate, diag.budget)} (
                {C.contextInspector.utilization(pct)})
              </span>
            </div>
            <div className="zz-ctx-bar" aria-hidden="true">
              <span className="zz-ctx-bar__prefix" style={{ width: `${prefixRatio}%` }} />
              <span className="zz-ctx-bar__suffix" style={{ width: `${suffixRatio}%` }} />
            </div>
            <div className="zz-ctx-meta-strip zz-tabular">
              <span>{C.contextInspector.prefixTokens(diag.prefixTokens)}</span>
              <span>{C.contextInspector.suffixTokens(diag.suffixTokens)}</span>
              <span>{C.contextInspector.threadsMeta(diag.activeThreadCount)}</span>
              <span>{C.contextInspector.knowledgeMeta(diag.knowledgeCount)}</span>
              <span>{C.contextInspector.rollupsMeta(diag.rollupCount)}</span>
              <span>{C.contextInspector.cardsMeta(diag.appliedCardIds.length)}</span>
            </div>
            <div className="zz-ctx-coords">
              {data.volumeTitle || data.actTitle ? (
                <span>
                  <em>{C.contextInspector.coordinateLabel}</em>{" "}
                  {[data.volumeTitle, data.actTitle, data.actProgress].filter(Boolean).join(" · ")}
                </span>
              ) : null}
              <span>
                <em>{C.contextInspector.lookaheadLabel}</em>{" "}
                {data.nextChapterTitle ?? C.contextInspector.lookaheadNone}
              </span>
            </div>
          </div>

          <div className="zz-ctx-zones">
            <section className="zz-ctx-zone" data-testid="ctx-zone-prefix">
              <h4>{C.contextInspector.prefixZone}</h4>
              <ul className="zz-ctx-layer-list">
                {prefixLayers.map((layer) => (
                  <li key={layer.id} className="zz-ctx-layer">
                    <header>
                      <span className="zz-ctx-layer__id zz-tabular">
                        L{layer.layer} · {layer.id}
                      </span>
                      <span className="zz-muted zz-tabular">{layer.tokens} tok</span>
                    </header>
                    <p className="zz-muted">{layer.reason}</p>
                    <p className="zz-ctx-layer__preview">{layer.preview}</p>
                  </li>
                ))}
              </ul>
            </section>

            <section className="zz-ctx-zone" data-testid="ctx-zone-suffix">
              <h4>{C.contextInspector.suffixZone}</h4>
              <ul className="zz-ctx-layer-list">
                {suffixLayers.map((layer) => (
                  <li key={layer.id} className="zz-ctx-layer">
                    <header>
                      <span className="zz-ctx-layer__id zz-tabular">
                        L{layer.layer} · {layer.id}
                      </span>
                      <span className="zz-muted zz-tabular">
                        {layer.required
                          ? C.contextInspector.requiredTag
                          : C.contextInspector.optionalTag}{" "}
                        · {layer.tokens} tok
                      </span>
                    </header>
                    <p className="zz-muted">{layer.reason}</p>
                    <p className="zz-ctx-layer__preview">{layer.preview}</p>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          {diag.matchedEntities.length > 0 ? (
            <section className="zz-ctx-entities">
              <h4>{C.contextInspector.entitiesTitle(diag.matchedEntities.length)}</h4>
              <ul className="zz-ctx-entity-list">
                {diag.matchedEntities.map((ent) => (
                  <li key={ent.id}>
                    <strong>{ent.name}</strong>
                    <span className="zz-muted">{C.bibleCenter.entityKindLabel(ent.kind)}</span>
                    {ent.related ? (
                      <span className="zz-meta-tag">{C.contextInspector.entityRelatedTag}</span>
                    ) : null}
                    {ent.lockedCount > 0 ? (
                      <span className="zz-meta-tag zz-meta-tag--accent">
                        <Lock size={10} aria-hidden="true" />
                        {C.contextInspector.entityLockTag(ent.lockedCount)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="zz-ctx-omitted">
            <h4>{C.contextInspector.omittedTitle(diag.omitted.length)}</h4>
            {diag.omitted.length ? (
              <ul>
                {diag.omitted.map((item, idx) => (
                  <li key={`${item.id}-${idx}`}>
                    <code>{item.id}</code>
                    <span className="zz-muted">{item.why}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="zz-muted">{C.contextInspector.omittedNone}</p>
            )}
          </section>
        </div>
      ) : null}
    </Dialog>
  );
}
