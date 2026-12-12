import React, { useState } from "react";
import { inspectChapterText } from "@zhizhang/fanqie/studio";
import { COPY } from "@zhizhang/ui/copy";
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
        试写一段
      </Button>
      {open ? (
        <Dialog
          title="试写一段"
          testId="trial-dialog"
          closeLabel={COPY.close}
          onClose={close}
          footer={
            <>
              <Button onClick={close} disabled={Boolean(busy)}>
                舍弃并退出
              </Button>
              <Button
                disabled={!body.trim()}
                onClick={() =>
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(body))
                    .catch(notifyError)
                }
              >
                复制正文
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
                存为第一章
              </Button>
            </>
          }
        >
          <div className="zz-stack">
            <p className="zz-muted">
              试写内容仅在当前窗口保留。点击生成会将灵感和节奏偏好发给主模型，关闭后舍弃未保存内容。
            </p>
            <TextField
              label="灵感"
              testId="trial-idea"
              value={idea}
              onChange={setIdea}
              placeholder="例如，停电那晚，楼道里多了一扇门。"
            />
            <Segmented<Style>
              label="节奏"
              value={style}
              onChange={setStyle}
              options={[
                { value: "fast", label: "快爽" },
                { value: "slow", label: "慢燃" },
                { value: "steady", label: "现实稳推" },
              ]}
            />
            <Button
              loading={busy === "generate"}
              data-testid="trial-generate"
              disabled={Boolean(busy) || !idea.trim()}
              onClick={() => void generate()}
            >
              生成候选段落
            </Button>
            {options.map((item, index) => (
              <div className="zz-panel-box" key={index}>
                <p>{item}</p>
                <Button size="sm" onClick={() => setBody(item)}>
                  采用第 {index + 1} 段
                </Button>
              </div>
            ))}
            <label className="zz-brief-field">
              正文
              <textarea
                data-testid="trial-body"
                className="zz-input"
                rows={6}
                value={body}
                maxLength={20000}
                placeholder="也可以直接在这里写下第一段。"
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            <p className="zz-muted">
              {report.metrics.hanCount} 个汉字 · {report.metrics.paragraphCount} 段 · 对白占比{" "}
              {report.metrics.dialogueRatio}% · 待核对 {report.hardIssues.length} 项
            </p>
            {workspace?.configured && !workspace.readonly ? (
              <TextField
                label="书名（保存时填写）"
                testId="trial-title"
                value={title}
                onChange={setTitle}
              />
            ) : (
              <p>配置可写工作区后即可保存为作品。</p>
            )}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
