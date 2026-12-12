import React from "react";
import { Activity, CheckCircle2, Layers } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import { DIAGNOSTIC_META, type ActRadarReport } from "@zhizhang/fanqie/studio";

function codeLabel(code: string): string {
  const entry = Object.entries(DIAGNOSTIC_META).find(([k]) => k === code);
  return entry ? `${entry[1].label} (${code})` : code;
}

/** 按幕连读顶部的非侵入式漂移与起收同质雷达（默认折叠，幕末复盘一键展开）。 */
export function ActDriftRadar({
  radar,
  readonly,
  onOpenChapter,
  onSettleAct,
}: {
  radar: ActRadarReport;
  readonly: boolean;
  onOpenChapter: (id: string) => void;
  onSettleAct?: () => void;
}) {
  const hasDrift = radar.driftTrend?.status === "drift";
  const hasSignals =
    radar.track1Summary.flaggedChapters > 0 ||
    radar.homogeneityAlerts.length > 0 ||
    hasDrift ||
    radar.crossChapterCliches.length > 0;

  return (
    <details
      className="zz-act-radar"
      data-testid="act-drift-radar"
      data-signal={hasSignals ? "attention" : "calm"}
    >
      <summary className="zz-act-radar__summary">
        <span className="zz-act-radar__lead">
          <Activity size={13} aria-hidden="true" />
          <strong>{C.outlineBoard.actRadarTitle}</strong>
        </span>
        <span className="zz-muted zz-tabular">
          {hasSignals
            ? C.outlineBoard.actRadarSummary(
                radar.track1Summary.flaggedChapters,
                radar.homogeneityAlerts.length,
                Boolean(hasDrift),
              )
            : C.outlineBoard.actRadarClean}
        </span>
      </summary>
      <div className="zz-act-radar__body">
        {radar.homogeneityAlerts.length > 0 ? (
          <div className="zz-act-radar__sec" data-testid="act-radar-homogeneity">
            <h4>{C.outlineBoard.actRadarHomogeneity}</h4>
            <ul className="zz-ref-list">
              {radar.homogeneityAlerts.map((alert, idx) => (
                <li key={`${alert.kind}-${idx}`} className="zz-ref-item zz-ref-item--warn">
                  <span>{alert.message}</span>
                  {alert.chapterId ? (
                    <button
                      type="button"
                      className="zz-link"
                      onClick={() => onOpenChapter(alert.chapterId ?? "")}
                    >
                      {C.outlineBoard.actReaderOpenChapter} ({alert.chapterId})
                    </button>
                  ) : alert.chapters?.length ? (
                    <div className="zz-row">
                      {alert.chapters.slice(0, 4).map((cid) => (
                        <button
                          key={cid}
                          type="button"
                          className="zz-link"
                          onClick={() => onOpenChapter(cid)}
                        >
                          {cid}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {radar.driftTrend ? (
          <div className="zz-act-radar__sec" data-testid="act-radar-drift">
            <h4>{C.outlineBoard.actRadarDrift}</h4>
            <p className="zz-muted zz-tabular">{radar.driftTrend.summaryLine}</p>
            {radar.driftTrend.flags.length > 0 ? (
              <div className="zz-row">
                {radar.driftTrend.flags.map((flag) => (
                  <span key={flag} className="zz-track-pill zz-track-pill--warn">
                    {flag}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {radar.crossChapterCliches.length > 0 ? (
          <div className="zz-act-radar__sec" data-testid="act-radar-cliches">
            <h4>{C.outlineBoard.actRadarCliches}</h4>
            <ul className="zz-ref-list">
              {radar.crossChapterCliches.slice(0, 5).map((item, idx) => (
                <li key={`${item.term}-${idx}`} className="zz-ref-item">
                  <span>{item.message}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {radar.track1Summary.topCodes.length > 0 ? (
          <div className="zz-act-radar__sec">
            <h4>{C.outlineBoard.actRadarTrack1Top}</h4>
            <div className="zz-row">
              {radar.track1Summary.topCodes.slice(0, 5).map((item) => (
                <span key={item.code} className="zz-track-pill zz-track-pill--bad zz-tabular">
                  {codeLabel(item.code)} ×{item.count}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {!hasSignals ? (
          <p className="zz-companion__ok">
            <CheckCircle2 size={13} aria-hidden="true" />
            {C.outlineBoard.actRadarClean}
          </p>
        ) : null}

        {!readonly && onSettleAct ? (
          <div className="zz-row">
            <Button
              size="xs"
              variant="soft"
              data-testid="act-radar-settle-btn"
              onClick={onSettleAct}
            >
              <Layers size={12} aria-hidden="true" />
              {C.outlineBoard.actRadarSettleCta}
            </Button>
          </div>
        ) : null}
      </div>
    </details>
  );
}
