import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Feather } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { DriftTrendReport, VoiceBaselineCard } from "@zhizhang/fanqie/studio";
import { getCachedWorkInspect } from "../../state/resourceCache";
import { useDesktopShallow } from "../../state/store";

/** L0 创作基因原生样段与近 10 章声线基准卡（默认折叠，不打断写作现场）。 */
export function BibleVoiceCard({
  workPath,
  voiceSamples,
}: {
  workPath: string;
  voiceSamples: readonly string[];
}) {
  const { rowsRev, chapterRev } = useDesktopShallow((s) => ({
    rowsRev: s.revisions.rows,
    chapterRev: s.revisions.chapter,
  }));
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState("");
  const [baseline, setBaseline] = useState<VoiceBaselineCard | null>(null);
  const [drift, setDrift] = useState<DriftTrendReport | null>(null);
  const guard = useRequestGuard(workPath);

  useEffect(() => {
    const isCurrent = guard();
    getCachedWorkInspect(workPath, {
      includeVoiceBaseline: true,
      includeOverdueForeshadowing: false,
      includeSeams: false,
    })
      .then((res) => {
        if (!isCurrent()) return;
        const messages = [
          res.changedIds.length ? C.bibleCenter.voiceInspectChanged(res.changedIds) : "",
          res.failedIds.length ? C.bibleCenter.voiceInspectFailed(res.failedIds) : "",
        ].filter(Boolean);
        setWarning(messages.join("。"));
        if (messages.length) {
          setBaseline(null);
          setDrift(null);
          return;
        }
        setBaseline(res.voiceBaseline ?? null);
        setDrift(res.driftTrend ?? null);
      })
      .catch(() => {
        if (isCurrent()) {
          setWarning(C.bibleCenter.voiceInspectError);
          setBaseline(null);
          setDrift(null);
        }
      });
  }, [workPath, rowsRev, chapterRev, guard]);

  return (
    <section className="zz-voice-card" data-testid="bible-voice-card">
      {warning ? <p role="alert">{warning}</p> : null}
      <div className="zz-voice-card__head">
        <button
          type="button"
          className="zz-hot-state__toggle"
          data-testid="bible-voice-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDown size={13} aria-hidden="true" />
          ) : (
            <ChevronRight size={13} aria-hidden="true" />
          )}
          <Feather size={13} aria-hidden="true" />
          <strong>{C.bibleCenter.voiceCardTitle}</strong>
          <span className="zz-muted zz-tabular">
            {C.bibleCenter.hotStateVoiceSamples(voiceSamples.length)}
          </span>
          {drift ? (
            <span
              className={
                drift.status === "drift"
                  ? "zz-track-pill zz-track-pill--warn"
                  : "zz-track-pill zz-track-pill--ok"
              }
              data-testid="bible-voice-drift-pill"
            >
              {drift.status === "drift"
                ? C.bibleCenter.voiceDriftWarn
                : C.bibleCenter.voiceDriftStable}
            </span>
          ) : null}
        </button>
      </div>

      {open ? (
        <div className="zz-voice-card__body" data-testid="bible-voice-body">
          <div className="zz-voice-card__sec">
            <h4>{C.bibleCenter.voiceSamplesHeading(voiceSamples.length)}</h4>
            {voiceSamples.length > 0 ? (
              <ul className="zz-voice-samples">
                {voiceSamples.map((sample, idx) => (
                  <li key={idx} className="zz-voice-sample">
                    <blockquote className="zz-cite-card__quote">{sample}</blockquote>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="zz-muted">{C.bibleCenter.voiceSamplesEmpty}</p>
            )}
          </div>

          <div className="zz-voice-card__sec">
            <h4>
              {baseline
                ? C.bibleCenter.voiceBaselineHeading(baseline.windowChapters)
                : C.bibleCenter.voiceBaselineHeading(10)}
            </h4>
            {baseline ? (
              <>
                <dl className="zz-voice-metrics zz-tabular" data-testid="bible-voice-metrics">
                  <div>
                    <dt>{C.bibleCenter.voiceMetricAvgPara}</dt>
                    <dd>{baseline.avgParaHan.toFixed(1)}</dd>
                  </div>
                  <div>
                    <dt>{C.bibleCenter.voiceMetricGe80}</dt>
                    <dd>{baseline.ge80ParaPct.toFixed(1)}%</dd>
                  </div>
                  <div>
                    <dt>{C.bibleCenter.voiceMetricDialogue}</dt>
                    <dd>{baseline.dialogueParaPct.toFixed(1)}%</dd>
                  </div>
                  <div>
                    <dt>{C.bibleCenter.voiceMetricBareDialogue}</dt>
                    <dd>{baseline.bareDialoguePct.toFixed(1)}%</dd>
                  </div>
                  <div>
                    <dt>{C.bibleCenter.voiceMetricColloq}</dt>
                    <dd>{baseline.structColloqPer1k.toFixed(1)}/千</dd>
                  </div>
                  <div>
                    <dt>{C.bibleCenter.voiceMetricExcl}</dt>
                    <dd>{baseline.exclPer1k.toFixed(1)}/千</dd>
                  </div>
                </dl>
                {drift ? <p className="zz-muted zz-tabular">{drift.summaryLine}</p> : null}
              </>
            ) : (
              <p className="zz-muted">{C.bibleCenter.voiceBaselineEmpty}</p>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
