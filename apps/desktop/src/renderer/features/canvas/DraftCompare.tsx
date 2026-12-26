import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Empty, IconButton, Notice, Skeleton } from "@zhizhang/ui/primitives";
import { inspectChapterDualTrack } from "@zhizhang/fanqie/studio";
import { desktop } from "../../state/desktop";
import {
  desktopStore,
  sameTarget,
  useDesktopShallow,
  type CompareRequest,
} from "../../state/store";
import { moveTabFocus } from "../../state/tab-navigation";
import { requireSavedEditor } from "../../state/editor-policy";
import { errorCode, errorText } from "../../format";
import { buildParagraphDiff, computeDiffStats, mergeParagraphChoices } from "./compare-diff";
import { isPendingCandidate } from "./pending-candidate";
import { CompareSheets } from "./CompareSheets";
import { countNonWhitespaceChars as countChars } from "../writing/ManuscriptPane";

export interface CompareSides {
  official: { title: string; body: string; revision: string; wordCount: number };
  candidate: { id: string; revision: string; title: string; body: string; wordCount: number };
}

interface RouteOption {
  id: string;
  routeIndex: number;
  routeLabel: string;
  routeSummary: string;
  isPrimary: boolean;
}

async function loadCompare(
  work: string,
  chapter: string,
  candidateId: string,
): Promise<CompareSides> {
  const [official, candidate] = await Promise.all([
    desktop.workbench("fanqie.chapter.get", { work, chapter }).catch((error: unknown) => {
      if (errorCode(error) === "input.not_found") return null;
      throw error;
    }),
    desktop.workbench("fanqie.candidate.get", { work, chapter, candidateId }),
  ]);
  if (!("revision" in candidate) || typeof candidate.revision !== "string" || !candidate.revision) {
    throw new Error(W.editor.compareUnavailable);
  }
  return {
    official: official
      ? {
          title: official.title,
          body: official.body,
          revision: official.revision,
          wordCount: countChars(official.body),
        }
      : { title: "", body: "", revision: "", wordCount: 0 },
    candidate: {
      id: candidateId,
      revision: candidate.revision,
      title: candidate.title,
      body: candidate.body,
      wordCount: candidate.wordCount,
    },
  };
}

function updatePending(request: CompareRequest, remaining: readonly RouteOption[]): void {
  const { selected, stagedChapters } = desktopStore.get();
  if (!sameTarget(selected?.target, request.target)) return;
  const next = { ...stagedChapters };
  if (remaining.length) next[request.chapter] = remaining[0].id;
  else delete next[request.chapter];
  desktopStore.set({ stagedChapters: next });
}

/**
 * 解耦双稿纸对照视图：
 * 直接读取本章沙箱候选稿列表（支持多路线切换），经 fanqie.candidate.accept / reject 单事务裁决。
 */
export function CompareView({
  request,
  pace,
  writing,
}: {
  request: CompareRequest;
  pace?: import("@zhizhang/fanqie/studio").BookPace;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
}) {
  const [activeCandidateId, setActiveCandidateId] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [routes, setRoutes] = useState<RouteOption[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [sides, setSides] = useState<CompareSides | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<Record<number, "official" | "candidate">>({});
  const [cursor, setCursor] = useState(0);
  const hunkRefs = useRef<Record<number, HTMLElement | null>>({});
  const { pendingBible, workGenre } = useDesktopShallow((s) => ({
    pendingBible: s.selected?.pendingBible ?? 0,
    workGenre: s.selected?.genre,
  }));
  const close = useCallback(() => {
    const route = desktopStore.get().route;
    if (route.kind === "compare" && route.request === request)
      desktopStore.set({ route: { kind: "writing" } });
  }, [request]);

  useEffect(() => {
    let alive = true;
    setLoadingList(true);
    desktop
      .workbench("fanqie.candidate.list", { work: request.target.path, chapter: request.chapter })
      .then(({ candidates }) => {
        if (!alive) return;
        const mapped = candidates.filter(isPendingCandidate).map((c, idx) => ({
          id: c.id,
          routeIndex: c.routeIndex ?? idx,
          routeLabel: c.routeLabel ?? c.id,
          routeSummary: c.routeSummary ?? "",
          isPrimary: Boolean(c.isPrimary || idx === 0),
        }));
        setRoutes(mapped);
        updatePending(request, mapped);
        setActiveCandidateId(
          request.candidateId && mapped.some((r) => r.id === request.candidateId)
            ? request.candidateId
            : (mapped[0]?.id ?? ""),
        );
        setLoadingList(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(errorText(err));
        setLoadingList(false);
      });
    return () => void (alive = false);
  }, [request, refresh]);

  useEffect(() => {
    if (!activeCandidateId) return setSides(null);
    let alive = true;
    setSides(null);
    setError("");
    setChoices({});
    setCursor(0);
    loadCompare(request.target.path, request.chapter, activeCandidateId)
      .then((value) => alive && setSides(value))
      .catch((err: unknown) => alive && setError(errorText(err)));
    return () => void (alive = false);
  }, [request.target.path, request.chapter, activeCandidateId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || busy || event.isComposing) return;
      if (
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]')
      ) {
        return;
      }
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, close]);

  const diff = useMemo(
    () => (sides ? buildParagraphDiff(sides.official.body, sides.candidate.body) : null),
    [sides],
  );
  const stats = useMemo(() => (diff ? computeDiffStats(diff) : null), [diff]);
  const dualTrackDelta = useMemo(() => {
    if (!sides) return null;
    const off = inspectChapterDualTrack(sides.official.body, {
      title: sides.official.title,
      genre: workGenre,
      pace,
      writing,
    });
    const cand = inspectChapterDualTrack(sides.candidate.body, {
      title: sides.candidate.title,
      genre: workGenre,
      pace,
      writing,
    });
    return {
      beforeT1: off.hardIssues.length + off.track1.length,
      afterT1: cand.hardIssues.length + cand.track1.length,
      beforeT2: off.track2.length,
      afterT2: cand.track2.length,
    };
  }, [sides, workGenre, pace, writing]);
  const changeCount = diff?.changeIndices.length ?? 0;
  const activeRow = diff && changeCount > 0 ? (diff.changeIndices[cursor % changeCount] ?? -1) : -1;
  const hunkNumberByRow = useMemo(() => {
    const map = new Map<number, number>();
    diff?.changeIndices.forEach((rowIdx, idx) => map.set(rowIdx, idx + 1));
    return map;
  }, [diff]);
  const selectedCandCount = useMemo(
    () =>
      diff
        ? diff.changeIndices.filter((idx) => (choices[idx] ?? "candidate") === "candidate").length
        : 0,
    [diff, choices],
  );
  useEffect(() => {
    hunkRefs.current[activeRow]?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [activeRow]);

  // 两份版本都来自当前屏幕。即使候选 id 没变，外部重存的内容也必须重新核对。
  const canDecide = !busy && !error && !loadingList && sides?.candidate.id === activeCandidateId;
  const decide = async (action: "accept" | "reject" | "partial") => {
    if (!canDecide || !sides || !diff || !requireSavedEditor()) return;
    const input = {
      work: request.target.path,
      chapter: request.chapter,
      candidateId: sides.candidate.id,
      candidateRevision: sides.candidate.revision,
    };
    const remaining = routes.filter((r) => r.id !== activeCandidateId);
    setBusy(true);
    try {
      if (action === "reject") {
        await desktop.workbench("fanqie.candidate.reject", input);
        updatePending(request, remaining);
        notify({ tone: "info", text: C.compare.discardDone });
        if (remaining.length) {
          setSides(null);
          setRoutes(remaining);
          setActiveCandidateId(remaining[0].id);
        } else close();
        return;
      }
      const res = await desktop.workbench("fanqie.candidate.accept", {
        ...input,
        base: sides.official.revision,
        ...(action === "partial" ? { mergedBody: mergeParagraphChoices(diff.rows, choices) } : {}),
      });
      const stale = res.staleDownstreamCandidates?.length ?? 0;
      updatePending(request, remaining);
      if (sameTarget(desktopStore.get().selected?.target, request.target)) {
        desktopStore.set((state) => ({
          adoptedUndo: {
            afterRevision: res.revision,
            target: request.target,
            chapter: request.chapter,
            title: sides.official.title,
            body: sides.official.body,
          },
          revisions: { ...state.revisions, chapter: state.revisions.chapter + 1 },
        }));
      }
      notify({
        tone: stale ? "warning" : "success",
        text: stale
          ? C.compare.staleDownstream(stale)
          : action === "partial"
            ? C.compare.mergeSaved
            : C.rail.adoptedUndoHint,
      });
      close();
    } catch (err) {
      // 保留错误，不自动重试写入；重新读到的稿件可能已经不再是作者看过的版本。
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const reload = () => {
    setError("");
    setSides(null);
    setRoutes([]);
    setActiveCandidateId("");
    setLoadingList(true);
    setRefresh((v) => v + 1);
  };

  const activeRoute = routes.find((r) => r.id === activeCandidateId);
  const delta = sides ? sides.candidate.wordCount - sides.official.wordCount : 0;
  const stepChange = (step: number) =>
    changeCount && setCursor((prev) => (prev + step + changeCount) % changeCount);

  return (
    <section className="zz-compare" data-testid="canvas-compare-view" aria-label={C.compare.title}>
      <header className="zz-decision-card" data-testid="decision-card">
        <div className="zz-decision-card__main">
          <div className="zz-decision-card__head">
            <h2 className="zz-decision-card__title">{C.rail.decisionTitle}</h2>
            {changeCount > 0 ? (
              <div className="zz-decision-card__nav">
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={C.compare.prevChange}
                  icon={<ChevronUp size={13} />}
                  onClick={() => stepChange(-1)}
                />
                <span className="zz-decision-card__pos">
                  {(cursor % changeCount) + 1}/{changeCount}
                </span>
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={C.compare.nextChange}
                  icon={<ChevronDown size={13} />}
                  onClick={() => stepChange(1)}
                />
              </div>
            ) : null}
          </div>
          <p className="zz-decision-card__sub">
            {C.compare.hint(request.chapter)}
            {sides ? ` · ${C.compare.wordsDelta(delta)}` : ""}
            {changeCount ? ` · ${C.compare.selectedSummary(selectedCandCount, changeCount)}` : ""}
          </p>
          {routes.length > 1 ? (
            <div
              className="zz-route-tabs"
              role="tablist"
              onKeyDown={moveTabFocus}
              aria-label={C.compare.routesLabel}
            >
              {routes.map((route, idx) => (
                <button
                  key={route.id}
                  type="button"
                  role="tab"
                  className="zz-route-tab"
                  data-testid={`compare-route-${idx}`}
                  aria-selected={route.id === activeCandidateId}
                  tabIndex={route.id === activeCandidateId ? 0 : -1}
                  disabled={busy}
                  aria-controls="zz-route-panel"
                  onClick={() => {
                    if (route.id !== activeCandidateId) {
                      setSides(null);
                      setActiveCandidateId(route.id);
                    }
                  }}
                >
                  <span>{C.compare.routeTab(idx, route.routeLabel)}</span>
                  {route.isPrimary ? (
                    <em className="zz-route-tab__badge">{C.compare.primaryRoute}</em>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}
          {activeRoute?.routeSummary ? (
            <p className="zz-route-summary">{activeRoute.routeSummary}</p>
          ) : null}
          {stats ? (
            <div className="zz-decision-card__chips" data-testid="compare-changes">
              <span className="zz-dchip zz-dchip--neutral">
                {changeCount ? C.compare.changesCount(changeCount) : C.compare.noChanges}
              </span>
              {stats.addedChars > 0 ? (
                <span className="zz-dchip zz-dchip--ok">{C.rail.addedChars(stats.addedChars)}</span>
              ) : null}
              {stats.removedChars > 0 ? (
                <span className="zz-dchip zz-dchip--bad">
                  {C.rail.removedChars(stats.removedChars)}
                </span>
              ) : null}
              {dualTrackDelta ? (
                <span
                  className={
                    dualTrackDelta.afterT1 === 0
                      ? "zz-dchip zz-dchip--ok"
                      : dualTrackDelta.afterT1 <= dualTrackDelta.beforeT1
                        ? "zz-dchip zz-dchip--neutral"
                        : "zz-dchip zz-dchip--warn"
                  }
                  data-testid="compare-hygiene-delta"
                >
                  {dualTrackDelta.beforeT1 === 0 && dualTrackDelta.afterT1 === 0
                    ? C.compare.hygieneClean
                    : C.compare.hygieneDelta(dualTrackDelta.beforeT1, dualTrackDelta.afterT1)}
                </span>
              ) : null}
              {dualTrackDelta && (dualTrackDelta.beforeT2 > 0 || dualTrackDelta.afterT2 > 0) ? (
                <span className="zz-dchip zz-dchip--neutral" data-testid="compare-vitality-delta">
                  {C.compare.vitalityDelta(dualTrackDelta.beforeT2, dualTrackDelta.afterT2)}
                </span>
              ) : null}
              {pendingBible > 0 ? (
                <span className="zz-dchip zz-dchip--warn">
                  {C.rail.pendingAlerts(pendingBible)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="zz-decision-card__actions">
          <Button
            size="sm"
            variant="text"
            data-testid="compare-discard"
            disabled={!canDecide}
            onClick={() => void decide("reject")}
          >
            {C.rail.decisionDiscard}
          </Button>
          {changeCount > 0 ? (
            <Button
              size="sm"
              variant="soft"
              data-testid="compare-merge-partial"
              loading={busy}
              disabled={!canDecide}
              onClick={() => void decide("partial")}
            >
              {C.rail.decisionPartial}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="decide"
            data-testid="compare-adopt"
            loading={busy}
            disabled={!canDecide}
            onClick={() => void decide("accept")}
          >
            {C.rail.decisionAccept}
          </Button>
          <IconButton
            size="xs"
            variant="ghost"
            label={C.compare.close}
            data-testid="compare-close"
            icon={<X size={14} />}
            disabled={busy}
            onClick={close}
          />
        </div>
      </header>

      {error ? (
        <div id="zz-route-panel" className="zz-compare__error">
          <Notice tone="bad" message={error} />
          <Button size="sm" onClick={reload} data-testid="compare-reload">
            {W.editor.reloadCompare}
          </Button>
        </div>
      ) : !loadingList && !activeCandidateId ? (
        <Empty title={C.compare.empty} />
      ) : !sides || !diff ? (
        <div id="zz-route-panel" className="zz-compare-sheets" aria-busy="true">
          <div className="zz-compare-sheet">
            <Skeleton lines={10} />
          </div>
          <div className="zz-compare-sheet">
            <Skeleton lines={10} />
          </div>
        </div>
      ) : (
        <CompareSheets
          sides={sides}
          diff={diff}
          hunkNumberByRow={hunkNumberByRow}
          activeRow={activeRow}
          choices={choices}
          hunkRefs={hunkRefs}
          onSelectCursor={setCursor}
          onChoose={(rowIndex, side) =>
            !busy && setChoices((prev) => ({ ...prev, [rowIndex]: side }))
          }
        />
      )}
    </section>
  );
}
