import React, { useEffect, useState } from "react";
import { COPY } from "@zhizhang/ui/copy";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import type { SerialRunView } from "../../../shared/contract/index.js";
import { notifyError } from "../../format";
import { desktop } from "../../state/desktop";
import { TextField } from "./TextField";

export function SerialDialog({
  workPath,
  readonly,
  onClose,
  onDone,
}: {
  workPath: string;
  readonly: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [runId, setRunId] = useState(`trial-${Date.now().toString(36)}`);
  const [start, setStart] = useState("1");
  const [end, setEnd] = useState("1");
  const [versions, setVersions] = useState("2");
  const [runs, setRuns] = useState<SerialRunView[]>([]);
  const [run, setRun] = useState<SerialRunView | undefined>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState("");

  const load = () =>
    desktop.workbench("fanqie.serial.list", { work: workPath }).then(setRuns).catch(notifyError);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workPath]);

  const input = () => ({
    work: workPath,
    runId: runId.trim(),
    startChapter: Number(start),
    endChapter: Number(end),
    versions: Number(versions),
  });

  const preview = async (next = input()) => {
    const result = await desktop.workbench("fanqie.serial.preview", next);
    setRevision(result.revision);
    setError(result.blockers.join("；"));
    return result;
  };

  const startRun = async (expected?: string, current: ReturnType<typeof input> = input()) => {
    setBusy("run");
    setError("");
    try {
      const result = await desktop.workbench("fanqie.serial.run", {
        ...current,
        expectedRevision: expected ?? revision,
      });
      setRun(result);
      setError(result.reason ?? "");
      await load();
      onDone();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const continueRun = async (item: SerialRunView) => {
    setRunId(item.runId);
    setStart(String(item.startChapter));
    setEnd(String(item.endChapter));
    setVersions(String(item.versions));
    const next = {
      work: workPath,
      runId: item.runId,
      startChapter: item.startChapter,
      endChapter: item.endChapter,
      versions: item.versions,
    };
    try {
      const p = await preview(next);
      await startRun(p.revision, next);
    } catch (err) {
      notifyError(err);
    }
  };

  const cancel = async () => {
    try {
      const result = await desktop.workbench("fanqie.serial.cancel", {
        work: workPath,
        runId: runId.trim(),
      });
      if (!result.cancelled) setError("当前没有运行中的连写任务");
    } catch (err) {
      notifyError(err);
    }
  };

  const freshRun = () => {
    setRunId(`trial-${Date.now().toString(36)}`);
    setRun(undefined);
    setRevision("");
    setError("");
  };

  return (
    <Dialog
      title="多版连写"
      closeLabel={COPY.close}
      testId="serial-dialog"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose} disabled={Boolean(busy)}>
            {COPY.close}
          </Button>
          <Button
            onClick={() => void preview().catch(notifyError)}
            disabled={Boolean(busy) || readonly}
          >
            预演
          </Button>
          <Button
            variant="primary"
            loading={busy === "run"}
            disabled={Boolean(busy) || readonly || !revision || Boolean(error)}
            onClick={() => void startRun()}
          >
            开始连写
          </Button>
        </>
      }
    >
      <div className="zz-stack">
        <p className="zz-muted">
          按章连续生成多条试读分支。每条分支只继承自己的前章，不写入正式正文；需要你比较后采用、审读和定稿。遇到跨幕未结算、缺章、硬错误或取消会停下并保留断点。
        </p>
        <p className="zz-muted">被阻断的断点无法继续时，可保留旧记录另开新编号重新连写。</p>
        <TextField label="连写编号" value={runId} onChange={setRunId} testId="serial-run-id" />
        <div className="zz-row">
          <TextField
            label="起始章"
            type="number"
            value={start}
            onChange={setStart}
            testId="serial-start"
          />
          <TextField
            label="结束章"
            type="number"
            value={end}
            onChange={setEnd}
            testId="serial-end"
          />
          <TextField
            label="版本数"
            type="number"
            value={versions}
            onChange={setVersions}
            testId="serial-versions"
          />
        </div>
        {error ? <p role="alert">{error}</p> : null}
        {busy ? (
          <div className="zz-row">
            <span className="zz-muted">正在生成，可取消；已保存的候选不会丢失。</span>
            <Button size="sm" onClick={() => void cancel()}>
              取消连写
            </Button>
          </div>
        ) : null}
        {run ? (
          <div className="zz-panel-box" data-testid="serial-result">
            <strong>
              {run.runId} · {run.status}
            </strong>
            {run.reason ? <p>{run.reason}</p> : null}
            {run.branches.map((branch) => (
              <p key={branch.branchId} className="zz-muted">
                {branch.branchId}：已保存 {branch.steps.length}/
                {run.endChapter - run.startChapter + 1} 章
                {branch.steps.length ? `（最近候选 ${branch.steps.at(-1)?.candidateId}）` : ""}
              </p>
            ))}
            {["blocked", "cancelled", "paused"].includes(run.status) ? (
              <Button
                size="sm"
                data-testid="serial-fresh-run"
                disabled={Boolean(busy)}
                onClick={freshRun}
              >
                另开新编号
              </Button>
            ) : null}
          </div>
        ) : null}
        {runs.length ? (
          <div className="zz-panel-box">
            <strong>最近连写</strong>
            {runs.slice(0, 8).map((item) => (
              <div key={item.runId} className="zz-row">
                <span className="zz-muted">
                  {item.runId} · {item.status} · {item.startChapter}-{item.endChapter} 章 ·{" "}
                  {item.versions} 版
                </span>
                {["running", "paused", "blocked", "cancelled"].includes(item.status) ? (
                  <Button
                    size="sm"
                    onClick={() => void continueRun(item)}
                    disabled={Boolean(busy) || readonly}
                  >
                    继续
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
