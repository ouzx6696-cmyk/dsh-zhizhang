import React, { useMemo, useState } from "react";
import { CheckCircle2, ClipboardCopy, Plus, X } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button } from "@zhizhang/ui/primitives";
import {
  formatForPlatformCopy,
  inspectChapterText,
  scanForbiddenWords,
} from "@zhizhang/fanqie/studio";
import { saveSettings } from "../../state/controller";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";

export function CompanionPreflightTab({
  chapterTitle,
  body,
}: {
  chapterTitle: string;
  body: string;
}) {
  const settings = useDesktop((s) => s.settings);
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

  const report = useMemo(() => inspectChapterText(body), [body]);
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

  const copyClean = async () => {
    const formatted = formatForPlatformCopy(body, { indent, stripMarkdown, normalizeQuotes });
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

  const issues = [...report.hardIssues, ...report.softHints];

  return (
    <div className="zz-stack" data-testid="companion-preflight-tab">
      <section className="zz-split-ref__section">
        <h4>{C.companion.preflightHardIssues}</h4>
        <p className="zz-muted">
          {C.companion.preflightMetrics(report.metrics.hanCount, report.metrics.dialogueRatio)}
        </p>
        {issues.length === 0 ? (
          <p className="zz-companion__ok">
            <CheckCircle2 size={13} aria-hidden="true" />
            {C.companion.preflightClean}
          </p>
        ) : (
          <ul className="zz-ref-list">
            {issues.slice(0, 10).map((issue, idx) => (
              <li key={`${issue.code}-${idx}`} className="zz-ref-item">
                <strong>{issue.label}</strong>
                <span>{issue.sample || issue.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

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
          disabled={!body.trim()}
          onClick={() => void copyClean()}
        >
          <ClipboardCopy size={13} aria-hidden="true" />
          {C.companion.copyBtn}
        </Button>
      </section>
    </div>
  );
}
