import React, { useState } from "react";
import { inspectChapterText } from "@zhizhang/fanqie/studio";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, Dialog, Segmented } from "@zhizhang/ui/primitives";
import { desktop } from "../../state/desktop";
import { createWork } from "../../state/controller";
import { useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";

type Style = "fast" | "slow" | "steady" | "layered";
const trialTasks = [
  ["opening", "试写开篇"],
  ["idea", "脑洞与简介"],
  ["scene", "打磨一场戏"],
  ["write", "贴文续写"],
  ["review", "只诊断"],
] as const;
type TrialTask = (typeof trialTasks)[number][0];
export function TrialDraft() {
  const workspace = useDesktop((s) => s.workspace);
  const grade = useDesktop((s) => s.settings?.engine.grade ?? "standard");
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState("");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [style, setStyle] = useState<Style>("steady");
  const [task, setTask] = useState<TrialTask>("opening");
  const prose = task === "opening" || task === "write";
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
      const result = await desktop.workbench("fanqie.trial", { idea, pace: style, task });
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
        premise: prose ? (task === "write" ? "" : idea) : body,
        grade,
        opening: prose ? body : undefined,
        writing: { pace: style },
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
                {prose ? C.trial.saveChapter : "作为构思新建作品"}
              </Button>
            </>
          }
        >
          <div className="zz-stack">
            <p className="zz-muted">临时试写不会创建作品。可比较最近三版，关闭后清空。</p>
            <label className="zz-brief-field">
              此刻想做什么
              <select
                className="zz-input"
                value={task}
                disabled={!!busy}
                onChange={(e) => {
                  const next = trialTasks.find(([id]) => id === e.target.value);
                  if (next) {
                    setTask(next[0]);
                    setOptions([]);
                  }
                }}
              >
                {trialTasks.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="zz-brief-field">
              {task === "opening" ? C.trial.ideaLabel : "要求或原文"}
              <textarea
                className="zz-input"
                data-testid="trial-idea"
                rows={4}
                maxLength={20000}
                value={idea}
                disabled={!!busy}
                onChange={(e) => setIdea(e.target.value)}
                placeholder={
                  task === "opening"
                    ? C.trial.ideaPlaceholder
                    : "粘贴一段原文，或写下需要解决的问题"
                }
              />
            </label>
            <Segmented<Style>
              label={C.trial.paceLabel}
              value={style}
              onChange={setStyle}
              options={[
                { value: "fast", label: C.trial.paceFast },
                { value: "slow", label: C.trial.paceSlow },
                { value: "steady", label: C.trial.paceSteady },
                { value: "layered", label: "叠档" },
              ]}
            />
            <Button
              loading={busy === "generate"}
              data-testid="trial-generate"
              disabled={Boolean(busy) || !idea.trim()}
              onClick={() => void generate()}
            >
              {task === "opening" ? C.trial.generate : trialTasks.find(([id]) => id === task)?.[1]}
            </Button>
            {options.map((item, index) => (
              <div className="zz-panel-box" key={index}>
                <p style={{ whiteSpace: "pre-wrap" }}>{item}</p>
                <Button
                  size="sm"
                  onClick={() => setBody(task === "write" ? `${idea}\n${item}` : item)}
                >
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
