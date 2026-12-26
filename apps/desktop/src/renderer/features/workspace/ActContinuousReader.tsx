import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpenText, CheckCircle2, Eye, EyeOff, Wrench } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, Empty } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { Bible } from "@zhizhang/fanqie/bible";
import {
  inspectActRadar,
  inspectSeam,
  seamTimeJumpWarning,
  type SeamDiagnostic,
} from "@zhizhang/fanqie/studio";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import type { CognitivePhaseId } from "../../../shared/views";
import { notifyError } from "../../format";
import { dispatchSkill, setCognitivePhase } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { getCachedBible } from "../../state/resourceCache";
import { useDesktopShallow, type ActReadRequest } from "../../state/store";
import { ActDriftRadar } from "./ActDriftRadar";

export type { ActReadRequest };

interface LoadedActChapter {
  row: ChapterRowView;
  body: string;
}

const ACT_PAGE_SIZE = 20;

/** 中栏「去章题按幕连读 + 接缝透视」视图：以读者直连视角通读整幕，并在物理接缝实时标注微倒带/气象起手/跨多日误用昨天。 */
export function ActContinuousReader({
  workPath,
  chapters,
  request,
  writing,
  readonly,
  onClose,
  onOpenChapter,
}: {
  workPath: string;
  chapters: readonly ChapterRowView[];
  request: ActReadRequest;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
  readonly: boolean;
  onClose: () => void;
  onOpenChapter: (id: string) => void;
}) {
  const { bibleRev, workGenre } = useDesktopShallow((s) => ({
    bibleRev: s.revisions.bible,
    workGenre: s.selected?.genre,
  }));
  const [docs, setDocs] = useState<LoadedActChapter[]>([]);
  const [bible, setBible] = useState<Bible | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [showMarks, setShowMarks] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(ACT_PAGE_SIZE);
  const rangeKey = `${workPath}:${request.startChapter}-${request.endChapter}`;
  const guard = useRequestGuard(rangeKey);
  const bodyCacheRef = useRef<Map<string, { revision: string; body: string }>>(new Map());

  useEffect(() => {
    setVisibleLimit(ACT_PAGE_SIZE);
    bodyCacheRef.current.clear();
  }, [rangeKey]);

  useEffect(() => {
    let alive = true;
    getCachedBible(workPath)
      .then((b) => {
        if (alive) setBible(b);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [workPath, bibleRev]);

  const allActRows = useMemo(
    () =>
      [...chapters]
        .filter((c) => c.position >= request.startChapter && c.position <= request.endChapter)
        .sort((a, b) => a.position - b.position),
    [chapters, request.startChapter, request.endChapter],
  );

  const pickedRows = useMemo(() => allActRows.slice(0, visibleLimit), [allActRows, visibleLimit]);

  useEffect(() => {
    const isCurrent = guard();
    const missing = pickedRows.filter((row) => {
      const hit = bodyCacheRef.current.get(row.id);
      return !hit || hit.revision !== row.revision;
    });
    if (missing.length > 0) setLoading(true);
    Promise.all(
      missing.map(async (row) => {
        const ch = await desktop.workbench("fanqie.chapter.get", {
          work: workPath,
          chapter: row.id,
        });
        bodyCacheRef.current.set(row.id, { revision: row.revision, body: ch.body });
      }),
    )
      .then(() => {
        if (!isCurrent()) return;
        const loaded: LoadedActChapter[] = [];
        for (const row of pickedRows) {
          const hit = bodyCacheRef.current.get(row.id);
          if (hit && hit.body.trim().length > 0) loaded.push({ row, body: hit.body });
        }
        setDocs(loaded);
      })
      .catch((err) => {
        if (isCurrent()) notifyError(err);
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
  }, [workPath, pickedRows, guard]);

  const seams = useMemo(() => {
    const map = new Map<string, SeamDiagnostic>();
    for (let i = 1; i < docs.length; i++) {
      const prev = docs[i - 1];
      const curr = docs[i];
      map.set(
        curr.row.id,
        inspectSeam({
          prevChapterId: prev.row.id,
          currChapterId: curr.row.id,
          prevBody: prev.body,
          currBody: curr.body,
          timeJumpWarning: seamTimeJumpWarning(bible, prev.row.position),
        }),
      );
    }
    return map;
  }, [docs, bible]);

  const radar = useMemo(() => {
    if (docs.length < 2) return null;
    return inspectActRadar(
      docs.map((item) => ({
        chapterId: item.row.id,
        position: item.row.position,
        title: item.row.title,
        body: item.body,
        timeJumpWarning: seamTimeJumpWarning(bible, item.row.position),
      })),
      { genre: workGenre, writing },
    );
  }, [docs, bible, workGenre, writing]);

  const totalWords = docs.reduce((sum, d) => sum + d.row.wordCount, 0);
  const totalIssues =
    [...seams.values()].reduce((sum, s) => sum + s.issues.length, 0) +
    (radar?.homogeneityAlerts.length ?? 0);

  const dispatchPrompt = async (
    prompt: string,
    skill: string,
    cognitivePhase?: CognitivePhaseId,
  ) => {
    try {
      if (cognitivePhase) setCognitivePhase(cognitivePhase);
      await dispatchSkill(prompt, skill, cognitivePhase ? { cognitivePhase } : undefined);
    } catch (err) {
      notifyError(err);
    }
  };

  const triggerActSettlement =
    request.actId && request.volume && !readonly
      ? () =>
          void dispatchPrompt(
            C.outlineBoard.actAcceptPrompt(
              request.volume ?? 1,
              request.actId ?? "",
              request.title,
              request.startChapter,
              request.endChapter,
            ),
            "ledger",
            "plan",
          )
      : undefined;

  return (
    <section className="zz-act-reader" data-testid="act-continuous-reader">
      <header className="zz-act-reader__head">
        <div className="zz-act-reader__meta">
          <Button size="sm" variant="ghost" data-testid="act-reader-back" onClick={onClose}>
            <ArrowLeft size={14} aria-hidden="true" />
            {C.outlineBoard.actReaderBack}
          </Button>
          <div className="zz-act-reader__titles">
            <strong className="zz-act-reader__title">
              <BookOpenText size={14} aria-hidden="true" />
              {request.title}
            </strong>
            <span className="zz-muted zz-tabular" data-testid="act-reader-summary">
              {C.outlineBoard.actReaderSummary(
                pickedRows.length,
                allActRows.length,
                docs.length,
                totalWords,
                totalIssues,
              )}
            </span>
          </div>
        </div>
        <div className="zz-row">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setShowMarks((v) => !v)}
            data-testid="act-reader-toggle-marks"
          >
            {showMarks ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} />}
            {showMarks ? C.outlineBoard.actReaderHideMarks : C.outlineBoard.actReaderShowMarks}
          </Button>
          {triggerActSettlement ? (
            <Button
              size="sm"
              variant="primary"
              data-testid="act-reader-accept"
              onClick={triggerActSettlement}
            >
              <CheckCircle2 size={13} aria-hidden="true" />
              {C.outlineBoard.acceptAct}
            </Button>
          ) : null}
        </div>
      </header>
      {request.goal ? <p className="zz-act-reader__goal zz-muted">{request.goal}</p> : null}
      {radar ? (
        <ActDriftRadar
          radar={radar}
          readonly={readonly}
          onOpenChapter={onOpenChapter}
          onSettleAct={triggerActSettlement}
        />
      ) : null}
      <div className="zz-act-reader__body">
        {loading && docs.length === 0 ? (
          <p className="zz-muted zz-act-reader__loading">{C.outlineBoard.actReaderLoading}</p>
        ) : docs.length === 0 ? (
          <div className="zz-act-reader__empty">
            <Empty title={C.outlineBoard.actReaderEmpty} />
            {pickedRows.length < allActRows.length ? (
              <div className="zz-row">
                <Button
                  size="sm"
                  variant="soft"
                  data-testid="act-reader-load-more"
                  onClick={() => setVisibleLimit((prev) => prev + ACT_PAGE_SIZE)}
                >
                  {C.outlineBoard.actReaderLoadMore(
                    allActRows.length - pickedRows.length,
                    Math.min(ACT_PAGE_SIZE, allActRows.length - pickedRows.length),
                  )}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <article className="zz-act-reader__sheet">
            {docs.map((item, idx) => {
              const seam = idx > 0 ? seams.get(item.row.id) : undefined;
              const prevId = idx > 0 ? docs[idx - 1].row.id : "";
              const paras = item.body
                .replace(/\r\n?/g, "\n")
                .split(/\n+/)
                .map((p) => p.trim())
                .filter(Boolean);
              return (
                <React.Fragment key={item.row.id}>
                  {idx > 0 ? (
                    <div
                      className="zz-act-seam"
                      data-issue={seam && seam.issues.length > 0 ? "warn" : "clean"}
                      data-testid={`act-seam-${item.row.id}`}
                    >
                      {seam && seam.issues.length > 0 ? (
                        <div className="zz-act-seam__alert">
                          <div className="zz-act-seam__notes">
                            {seam.issues.map((iss, j) => (
                              <span key={`${iss.kind}-${j}`}>{iss.detail}</span>
                            ))}
                          </div>
                          <div className="zz-row">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => onOpenChapter(item.row.id)}
                            >
                              {C.outlineBoard.actReaderOpenChapter}
                            </Button>
                            {!readonly ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  void dispatchPrompt(
                                    C.outlineBoard.actReaderFixSeamPrompt(
                                      prevId,
                                      item.row.id,
                                      seam.issues.map((x) => x.detail).join("；"),
                                    ),
                                    "revise",
                                    "edit",
                                  )
                                }
                              >
                                <Wrench size={12} aria-hidden="true" />
                                {C.outlineBoard.actReaderFixSeam}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : showMarks ? (
                        <span className="zz-act-seam__mark">
                          {C.outlineBoard.actReaderSeamClean(prevId, item.row.id)}
                        </span>
                      ) : (
                        <hr className="zz-act-seam__line" />
                      )}
                    </div>
                  ) : null}
                  {showMarks ? (
                    <div className="zz-act-reader__mark">
                      <span>{item.row.title || item.row.id}</span>
                      <button
                        type="button"
                        className="zz-link"
                        onClick={() => onOpenChapter(item.row.id)}
                      >
                        {C.outlineBoard.actReaderOpenChapter}
                      </button>
                    </div>
                  ) : null}
                  {paras.map((p, pIdx) => (
                    <p key={`${item.row.id}-${pIdx}`}>{p}</p>
                  ))}
                </React.Fragment>
              );
            })}
            {pickedRows.length < allActRows.length ? (
              <div className="zz-row">
                <Button
                  size="sm"
                  variant="soft"
                  data-testid="act-reader-load-more"
                  onClick={() => setVisibleLimit((prev) => prev + ACT_PAGE_SIZE)}
                >
                  {C.outlineBoard.actReaderLoadMore(
                    allActRows.length - pickedRows.length,
                    Math.min(ACT_PAGE_SIZE, allActRows.length - pickedRows.length),
                  )}
                </Button>
              </div>
            ) : null}
          </article>
        )}
      </div>
    </section>
  );
}
