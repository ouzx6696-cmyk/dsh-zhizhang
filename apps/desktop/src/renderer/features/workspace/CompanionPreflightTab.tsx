import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  Plus,
  Wrench,
  X,
} from "lucide-react";
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import {
  formatForPlatformCopy,
  inspectChapterDualTrack,
  scanForbiddenWords,
  semiClassicalLimit,
} from "@zhizhang/fanqie/studio";
import { dispatchSkill, saveSettings, setCognitivePhase } from "../../state/controller";
import { requireSavedEditor } from "../../state/editor-policy";
import { useDesktopShallow } from "../../state/store";
import { notifyError } from "../../format";

export function CompanionPreflightTab({
  chapterTitle,
  body,
  genre,
  pace,
  writing,
  readonly = false,
  onJumpLine,
}: {
  chapterTitle: string;
  body: string;
  genre?: string;
  pace?: import("@zhizhang/fanqie/studio").BookPace;
  writing?: import("@zhizhang/fanqie/schemas").WritingProfile;
  readonly?: boolean;
  onJumpLine?: (line: number) => void;
}) {
  const { settings, pending } = useDesktopShallow((s) => ({
    settings: s.settings,
    pending: s.focus.dirty,
  }));
  const customWords = useMemo(
    () => settings?.writer?.forbiddenWords ?? [],
    [settings?.writer?.forbiddenWords],
  );
  const showTelemetry = Boolean(settings?.writer?.showTelemetry);
  const [wordInput, setWordInput] = useState("");
  const [indent, setIndent] = useState(false);
  const [stripMarkdown, setStripMarkdown] = useState(true);
  const [normalizeQuotes, setNormalizeQuotes] = useState(false);
  const [saving, setSaving] = useState(false);

  const report = useMemo(
    () => inspectChapterDualTrack(body, { title: chapterTitle, genre, pace, writing }),
    [body, chapterTitle, genre, pace, writing],
  );
  const semiLimit = useMemo(() => semiClassicalLimit(genre ?? ""), [genre]);
  const scan = useMemo(() => scanForbiddenWords(body, customWords, true), [body, customWords]);

  const updateWords = async (next: string[]) => {
    setSaving(true);
    try {
      await saveSettings({ writer: { forbiddenWords: next, showTelemetry } });
    } catch (err) {
      notifyError(err);
    } finally {
      setSaving(false);
    }
  };

  const addWord = () => {
    const clean = wordInput.trim();
    if (!clean || customWords.includes(clean)) {
      setWordInput("");
      return;
    }
    setWordInput("");
    void updateWords([...customWords, clean]);
  };

  const formatted = useMemo(
    () => formatForPlatformCopy(body, { indent, stripMarkdown, normalizeQuotes }),
    [body, indent, stripMarkdown, normalizeQuotes],
  );
  const copyClean = async () => {
    if (!requireSavedEditor() || !formatted.trim()) return;
    const full = chapterTitle ? `${chapterTitle}\n\n${formatted}` : formatted;
    if (!navigator.clipboard?.writeText) {
      notify({ tone: "warning", text: C.topbar.copyFailed });
      return;
    }
    try {
      await navigator.clipboard.writeText(full);
      notify({ tone: "success", text: C.companion.copyDone(full.length) });
    } catch {
      notify({ tone: "warning", text: C.topbar.copyFailed });
    }
  };

  const handleTrack1SurgicalFix = () => {
    const codes = [...new Set(report.track1.map((d) => d.code))];
    const lines = [
      ...new Set(
        report.track1.map((d) => d.line).filter((n): n is number => typeof n === "number" && n > 0),
      ),
    ].slice(0, 8);
    setCognitivePhase("edit");
    void dispatchSkill(C.companion.preflightTrack1FixPrompt(codes, lines), "revise", {
      cognitivePhase: "edit",
    }).catch(notifyError);
  };

  if (pending)
    return (
      <p role="status" className="zz-muted" data-testid="preflight-pending">
        {W.editor.preflightDirty}
      </p>
    );
  const track1Total = report.hardIssues.length + report.track1.length;

  return (
    <div className="zz-stack" data-testid="companion-preflight-tab">
      <section className="zz-split-ref__section" data-testid="preflight-track1">
        <div className="zz-companion__sec-head">
          <h4>{C.companion.preflightTrack1Title}</h4>
          <span
            className={
              track1Total > 0
                ? "zz-track-pill zz-track-pill--bad"
                : "zz-track-pill zz-track-pill--ok"
            }
            data-testid="preflight-track1-count"
          >
            {C.companion.preflightTrack1Count(track1Total)}
          </span>
        </div>
        <p className="zz-muted zz-tabular">
          {C.companion.preflightMetricsFull(
            report.hanCount,
            report.fanqieCount,
            report.rhythm.avgParaHan,
            report.rhythm.dialogueParaPct,
            report.rhythm.semiClassicalPer10k,
            semiLimit,
          )}
        </p>
        {track1Total === 0 ? (
          <p className="zz-companion__ok">
            <CheckCircle2 size={13} aria-hidden="true" />
            {C.companion.preflightClean}
          </p>
        ) : (
          <>
            <ul className="zz-ref-list">
              {report.hardIssues.slice(0, 6).map((issue, idx) => (
                <li key={`hard-${issue.code}-${idx}`} className="zz-ref-item zz-ref-item--bad">
                  <div className="zz-companion__item-head">
                    <strong>
                      <AlertTriangle size={12} aria-hidden="true" /> {issue.label}
                    </strong>
                    {issue.line && onJumpLine ? (
                      <button
                        type="button"
                        className="zz-line-jump"
                        title={C.companion.preflightJumpLine(issue.line)}
                        onClick={() => onJumpLine(issue.line ?? 1)}
                      >
                        <Crosshair size={11} aria-hidden="true" />
                        {C.companion.preflightLineTag(issue.line)}
                      </button>
                    ) : null}
                  </div>
                  <span>{issue.sample || issue.detail}</span>
                </li>
              ))}
              {report.track1.slice(0, 10).map((diag, idx) => {
                const targetLine = diag.line ?? diag.lines?.[0];
                return (
                  <li key={`t1-${diag.code}-${idx}`} className="zz-ref-item zz-ref-item--bad">
                    <div className="zz-companion__item-head">
                      <strong>
                        <code className="zz-diag-code">[卫生/{diag.code}]</code> {diag.label}
                      </strong>
                      {targetLine && onJumpLine ? (
                        <button
                          type="button"
                          className="zz-line-jump"
                          data-testid={`preflight-jump-${diag.code}-${idx}`}
                          title={C.companion.preflightJumpLine(targetLine)}
                          onClick={() => onJumpLine(targetLine)}
                        >
                          <Crosshair size={11} aria-hidden="true" />
                          {C.companion.preflightLineTag(targetLine)}
                        </button>
                      ) : null}
                    </div>
                    <span>{diag.message}</span>
                  </li>
                );
              })}
            </ul>
            {!readonly && report.track1.length > 0 ? (
              <Button
                size="xs"
                variant="soft"
                data-testid="preflight-track1-fix"
                onClick={handleTrack1SurgicalFix}
              >
                <Wrench size={12} aria-hidden="true" />
                {C.companion.preflightTrack1Fix}
              </Button>
            ) : null}
          </>
        )}
      </section>

      <details className="zz-preflight-track2" data-testid="preflight-track2">
        <summary className="zz-preflight-track2__summary">
          <span className="zz-preflight-track2__lead">
            <Activity size={13} aria-hidden="true" />
            {C.companion.preflightTrack2Title}
          </span>
          <span className="zz-meta-tag zz-tabular">
            {C.companion.preflightTrack2Count(report.track2.length)}
          </span>
        </summary>
        <div className="zz-preflight-track2__body">
          {report.track2.length === 0 ? (
            <p className="zz-muted">{C.companion.preflightTrack2Empty}</p>
          ) : (
            <ul className="zz-ref-list">
              {report.track2.map((diag, idx) => {
                const targetLine = diag.line ?? diag.lines?.[0];
                return (
                  <li key={`t2-${diag.code}-${idx}`} className="zz-ref-item">
                    <div className="zz-companion__item-head">
                      <strong>
                        <code className="zz-diag-code">[生命力/{diag.code}]</code> {diag.label}
                      </strong>
                      {targetLine && onJumpLine ? (
                        <button
                          type="button"
                          className="zz-line-jump"
                          title={C.companion.preflightJumpLine(targetLine)}
                          onClick={() => onJumpLine(targetLine)}
                        >
                          {C.companion.preflightLineTag(targetLine)}
                        </button>
                      ) : null}
                    </div>
                    <span>{diag.message}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </details>

      <section className="zz-split-ref__section">
        <div className="zz-companion__sec-head">
          <h4>{C.companion.forbiddenTitle}</h4>
          <span className="zz-meta-tag">
            {scan.totalHits > 0
              ? C.companion.forbiddenHits(scan.totalHits)
              : C.companion.forbiddenClean}
          </span>
        </div>
        <div className="zz-row">
          <input
            type="text"
            className="zz-input"
            data-testid="companion-forbidden-input"
            value={wordInput}
            disabled={saving}
            placeholder={C.companion.forbiddenPlaceholder}
            onChange={(e) => setWordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addWord();
              }
            }}
          />
          <Button size="xs" variant="soft" disabled={saving || !wordInput.trim()} onClick={addWord}>
            <Plus size={12} aria-hidden="true" />
            {C.companion.forbiddenAdd}
          </Button>
        </div>
        {customWords.length > 0 ? (
          <div className="zz-companion__word-chips">
            {customWords.map((word) => (
              <span key={word} className="zz-attach-tag">
                {word}
                <button
                  type="button"
                  aria-label={C.warehouse.extraDirRemove}
                  onClick={() => void updateWords(customWords.filter((w) => w !== word))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {scan.hits.length > 0 ? (
          <ul className="zz-ref-list">
            {scan.hits.map((hit) => (
              <li key={hit.word} className="zz-ref-item">
                <strong>
                  {hit.word} ×{hit.count}
                </strong>
                <span>{hit.sample}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="zz-split-ref__section">
        <div className="zz-companion__checks">
          <label className="zz-companion__check">
            <input
              type="checkbox"
              checked={stripMarkdown}
              onChange={(e) => setStripMarkdown(e.target.checked)}
            />
            <span>{C.companion.copyStripMd}</span>
          </label>
          <label className="zz-companion__check">
            <input type="checkbox" checked={indent} onChange={(e) => setIndent(e.target.checked)} />
            <span>{C.companion.copyIndent}</span>
          </label>
          <label className="zz-companion__check">
            <input
              type="checkbox"
              checked={normalizeQuotes}
              onChange={(e) => setNormalizeQuotes(e.target.checked)}
            />
            <span>{C.companion.copyNormalizeQuotes}</span>
          </label>
        </div>
        <Button
          size="sm"
          variant="primary"
          data-testid="companion-copy-clean"
          disabled={!formatted.trim()}
          onClick={() => void copyClean()}
        >
          <ClipboardCopy size={13} aria-hidden="true" />
          {C.companion.copyBtn}
        </Button>
      </section>
    </div>
  );
}
