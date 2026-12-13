import React, { useState } from "react";
import { inspectChapterText } from "@zhizhang/fanqie/studio";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, Dialog, Segmented } from "@zhizhang/ui/primitives";
import { desktop } from "../../state/desktop";
import { createWork } from "../../state/controller";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";

type Style = "fast" | "slow" | "steady";
export function TrialDraft() {
  const workspace = useDesktop((s) => s.workspace);
  const grade = useDesktop((s) => s.settings?.engine.grade ?? "standard");
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState("");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState<Style>("steady");
  const [busy, setBusy] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const report = inspectChapterText(body, { pace: style });
  function close() {
    if (busy) return;
    setOpen(false);
    setOptions([]);
    setBody("");
    setIdea("");
    setTitle("");
  }
  async function generate() {
    setBusy("generate");
    try {
      const result = await desktop.workbench("fanqie.trial", { idea, pace: style });
      setOptions((prev) => [...prev, result.body].slice(-3));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy("");
    }
  }
  async function save() {
    setBusy("save");
    try {
      await createWork({
        title: title.trim(),
        premise: idea,
        grade,
        opening: body,
        openingPace: style,
      });
      setOpen(false);
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy("");
    }
  }
  return (
    <>
      <Button data-testid="trial-open" onClick={() => setOpen(true)}>
        {C.trial.trigger}
      </Button>
      {open ? (
        <Dialog
          title={C.trial.title}
          testId="trial-dialog"
          closeLabel={COPY.close}
          onClose={close}
          footer={
            <>
              <Button onClick={close} disabled={Boolean(busy)}>
                {C.trial.discardExit}
              </Button>
              <Button
                disabled={!body.trim()}
                onClick={() =>
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(body))
                    .catch(notifyError)
                }
              >
                {C.trial.copyBody}
              </Button>
              <Button
                variant="primary"
                data-testid="trial-save"
                loading={busy === "save"}
                disabled={
                  Boolean(busy) ||
                  !workspace?.configured ||
                  workspace.readonly ||
                  !title.trim() ||
                  !body.trim()
                }
                onClick={() => void save()}
              >
                {C.trial.saveChapter}
              </Button>
            </>
          }
        >
          <div className="zz-stack">
            <p className="zz-muted">{C.trial.hint}</p>
            <TextField
              label={C.trial.ideaLabel}
              testId="trial-idea"
              value={idea}
              onChange={setIdea}
              placeholder={C.trial.ideaPlaceholder}
            />
            <Segmented<Style>
              label={C.trial.paceLabel}
              value={style}
              onChange={setStyle}
              options={[
                { value: "fast", label: C.trial.paceFast },
                { value: "slow", label: C.trial.paceSlow },
                { value: "steady", label: C.trial.paceSteady },
              ]}
            />
            <Button
              loading={busy === "generate"}
              data-testid="trial-generate"
              disabled={Boolean(busy) || !idea.trim()}
              onClick={() => void generate()}
            >
              {C.trial.generate}
            </Button>
            {options.map((item, index) => (
              <div className="zz-panel-box" key={index}>
                <p>{item}</p>
                <Button size="sm" onClick={() => setBody(item)}>
                  {C.trial.adoptOption(index + 1)}
                </Button>
              </div>
            ))}
            <label className="zz-brief-field">
              {C.trial.bodyLabel}
              <textarea
                data-testid="trial-body"
                className="zz-input"
                rows={6}
                value={body}
                maxLength={20000}
                placeholder={C.trial.bodyPlaceholder}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            <p className="zz-muted">
              {C.trial.metricsSummary(
                report.metrics.hanCount,
                report.metrics.paragraphCount,
                report.metrics.dialogueRatio,
                report.hardIssues.length,
              )}
            </p>
            {workspace?.configured && !workspace.readonly ? (
              <TextField
                label={C.trial.titleLabel}
                testId="trial-title"
                value={title}
                onChange={setTitle}
              />
            ) : (
              <p>{C.trial.needWritableWorkspace}</p>
            )}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
