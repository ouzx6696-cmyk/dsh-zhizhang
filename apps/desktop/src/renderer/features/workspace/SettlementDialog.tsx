import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { WorkPlanView } from "@zhizhang/fanqie";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import { COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import type { SerialArchiveView, SerialSettlementView } from "../../../shared/contract/index.js";
import { notifyError } from "../../format";
import { askConfirm } from "../../state/confirm";
import { desktop } from "../../state/desktop";
import { TextField } from "./TextField";

type SettlementCheck = SerialSettlementView["checks"][number];
type EvidenceDraft = Record<string, { choiceQuote: string; consequenceQuote: string }>;

interface SettlementBoundary {
  key: string;
  scope: "act" | "volume";
  volume: number;
  startChapter: number;
  endChapter: number;
  title: string;
  label: string;
}

function needsEvidence(check: SettlementCheck) {
  const checkpoint = check.checkpoint;
  return (
    checkpoint.due.length > 0 ||
    (!checkpoint.schedule && Boolean(checkpoint.choice || checkpoint.consequence))
  );
}

function buildEvidence(
  preview: SerialSettlementView,
  draft: EvidenceDraft,
): SerialSettlementView["promiseEvidence"] {
  const revisions = new Map(preview.sources.map((item) => [item.chapterId, item.revision]));
  const evidence: SerialSettlementView["promiseEvidence"] = [];
  for (const check of preview.checks) {
    if (!needsEvidence(check)) continue;
    const entry = draft[check.chapterId];
    const choiceQuote = entry?.choiceQuote.trim() ?? "";
    const consequenceQuote = entry?.consequenceQuote.trim() ?? "";
    if (!choiceQuote || !consequenceQuote) continue;
    const revision = revisions.get(check.chapterId);
    if (!revision) continue;
    evidence.push({
      chapterId: check.chapterId,
      revision,
      choiceQuote,
      consequenceQuote,
    });
  }
  return evidence;
}

export function SettlementDialog({
  workPath,
  plan,
  chapters,
  readonly,
  onClose,
  onDone,
}: {
  workPath: string;
  plan: WorkPlanView;
  chapters: readonly ChapterRowView[];
  readonly: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [archives, setArchives] = useState<SerialArchiveView[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [preview, setPreview] = useState<SerialSettlementView | undefined>();
  const [evidence, setEvidence] = useState<EvidenceDraft>({});
  const [summary, setSummary] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      setArchives(await desktop.workbench("fanqie.serial.archives", { work: workPath }));
    } catch (err) {
      notifyError(err);
    }
  }, [workPath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const boundaries = useMemo<SettlementBoundary[]>(() => {
    const finalAt = (position: number) =>
      chapters.some((chapter) => chapter.position === position && chapter.status === "final");
    const result: SettlementBoundary[] = [];
    for (const volume of plan.volumes) {
      for (const act of volume.acts) {
        if (!finalAt(act.endChapter)) continue;
        result.push({
          key: `act:${volume.volume}:${act.id}:${act.startChapter}-${act.endChapter}`,
          scope: "act",
          volume: volume.volume,
          startChapter: act.startChapter,
          endChapter: act.endChapter,
          title: act.title,
          label: `第${volume.volume}卷 · 幕「${act.title}」第${act.startChapter}-${act.endChapter}章`,
        });
      }
      if (finalAt(volume.endChapter)) {
        result.push({
          key: `volume:${volume.volume}:${volume.startChapter}-${volume.endChapter}`,
          scope: "volume",
          volume: volume.volume,
          startChapter: volume.startChapter,
          endChapter: volume.endChapter,
          title: volume.title,
          label: `第${volume.volume}卷「${volume.title}」第${volume.startChapter}-${volume.endChapter}章`,
        });
      }
    }
    return result.sort(
      (left, right) =>
        left.endChapter - right.endChapter ||
        (left.scope === right.scope ? 0 : left.scope === "act" ? -1 : 1),
    );
  }, [plan.volumes, chapters]);

  const selected = boundaries.find((boundary) => boundary.key === selectedKey);
  const isArchived = (boundary: SettlementBoundary) =>
    archives.some(
      (archive) =>
        archive.scope === boundary.scope &&
        archive.startChapter === boundary.startChapter &&
        archive.endChapter === boundary.endChapter,
    );
  const evidenceChecks =
    selected?.scope === "act" && preview ? preview.checks.filter(needsEvidence) : [];

  const selectBoundary = (key: string) => {
    setSelectedKey(key);
    setPreview(undefined);
    setEvidence({});
    setSummary("");
    setDirty(false);
    setError("");
  };

  const updateEvidence = (
    chapterId: string,
    field: "choiceQuote" | "consequenceQuote",
    value: string,
  ) => {
    setEvidence((current) => {
      const prior = current[chapterId] ?? { choiceQuote: "", consequenceQuote: "" };
      return { ...current, [chapterId]: { ...prior, [field]: value } };
    });
    setDirty(true);
  };

  const previewNow = async () => {
    if (!selected || busy || readonly) return;
    setBusy("preview");
    setError("");
    try {
      const evidenceInput =
        selected.scope === "act" && preview ? buildEvidence(preview, evidence) : [];
      const result = await desktop.workbench("fanqie.serial.settlementPreview", {
        work: workPath,
        scope: selected.scope,
        endChapter: selected.endChapter,
        ...(evidenceInput.length > 0 ? { promiseEvidence: evidenceInput } : {}),
      });
      setPreview(result);
      setDirty(false);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const confirm = async () => {
    if (!selected || !preview || dirty || preview.blockers.length > 0 || busy || readonly) return;
    const ok = await askConfirm({
      title: "确认结算",
      message: `将结算${selected.label}。结算后会写入归档并供后续章节继承。`,
      confirmLabel: "确认结算",
      danger: true,
    });
    if (!ok) return;
    setBusy("confirm");
    setError("");
    try {
      const evidenceInput = selected.scope === "act" ? buildEvidence(preview, evidence) : [];
      await desktop.workbench("fanqie.serial.settlementConfirm", {
        work: workPath,
        scope: selected.scope,
        endChapter: selected.endChapter,
        expectedRevision: preview.revision,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(evidenceInput.length > 0 ? { promiseEvidence: evidenceInput } : {}),
      });
      notify({ tone: "success", text: "幕/卷结算已归档" });
      setPreview(undefined);
      setEvidence({});
      setSummary("");
      setDirty(false);
      await reload();
      onDone();
    } catch (err) {
      setDirty(true);
      setError("结算失败，请重新预演后核对阻断项");
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  return (
    <Dialog
      title="幕/卷结算"
      closeLabel={COPY.close}
      testId="settlement-dialog"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose} disabled={Boolean(busy)}>
            {COPY.close}
          </Button>
          <Button
            onClick={() => void previewNow()}
            loading={busy === "preview"}
            disabled={Boolean(busy) || readonly || !selected}
            data-testid="settlement-preview"
          >
            {preview ? "重新预演" : "预演"}
          </Button>
          <Button
            variant="primary"
            onClick={() => void confirm()}
            loading={busy === "confirm"}
            disabled={
              Boolean(busy) ||
              readonly ||
              !selected ||
              !preview ||
              dirty ||
              preview.blockers.length > 0
            }
            data-testid="settlement-confirm"
          >
            确认结算
          </Button>
        </>
      }
    >
      <div className="zz-stack">
        <p className="zz-muted">
          幕末结算按章收集读者承诺的选择与后果正文引文；卷末结算还要求所有幕已结算。预演不会写入归档，确认后才会归档。
        </p>
        <div className="zz-field">
          <label className="zz-field__label" htmlFor="settlement-boundary">
            结算边界
          </label>
          <select
            id="settlement-boundary"
            className="zz-input"
            data-testid="settlement-boundary"
            value={selectedKey}
            disabled={Boolean(busy) || readonly}
            onChange={(event) => selectBoundary(event.target.value)}
          >
            <option value="">请选择已结束的幕或卷</option>
            {boundaries.map((boundary) => (
              <option key={boundary.key} value={boundary.key}>
                {boundary.label}
                {isArchived(boundary) ? "（已结算）" : ""}
              </option>
            ))}
          </select>
          {boundaries.length === 0 ? (
            <span className="zz-field__hint">暂无可结算的幕/卷；需该幕或卷的最后一章已定稿。</span>
          ) : null}
        </div>
        {selected ? (
          <p className="zz-muted">
            已选：{selected.label}
            {isArchived(selected) ? "（已有归档，可重新预演核对）" : ""}
          </p>
        ) : null}
        {readonly ? <p role="alert">当前作品只读，不能结算。</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {preview ? (
          <>
            {preview.blockers.length > 0 ? (
              <div className="zz-panel-box" role="alert">
                <strong>结算前还需处理</strong>
                <ul>
                  {preview.blockers.map((blocker, index) => (
                    <li key={`${blocker}-${index}`}>{blocker}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p role="status">预演通过，可以确认结算。</p>
            )}
            {evidenceChecks.map((check) => {
              const draft = evidence[check.chapterId] ?? {
                choiceQuote: "",
                consequenceQuote: "",
              };
              const checkpoint = check.checkpoint;
              return (
                <div key={check.chapterId} className="zz-panel-box">
                  <strong>
                    {check.chapterId} · 承诺证据
                    {check.evidence.state === "located" ? "（已定位）" : "（待核对）"}
                  </strong>
                  {checkpoint.choice ? (
                    <p className="zz-muted">章纲承诺·选择：{checkpoint.choice}</p>
                  ) : null}
                  {checkpoint.consequence ? (
                    <p className="zz-muted">章纲承诺·后果：{checkpoint.consequence}</p>
                  ) : null}
                  {checkpoint.schedule ? (
                    <p className="zz-muted">
                      已暂缓至第{checkpoint.schedule.until}章：{checkpoint.schedule.reason}
                    </p>
                  ) : null}
                  {checkpoint.due.map((due) => (
                    <p key={due.from} className="zz-muted">
                      第{due.from}章延至本章：{due.expected || due.reason || "核对回收"}
                    </p>
                  ))}
                  <TextField
                    label="选择处原文（逐字引用正文）"
                    value={draft.choiceQuote}
                    onChange={(value) => updateEvidence(check.chapterId, "choiceQuote", value)}
                    testId={`settlement-evidence-${check.chapterId}-choice`}
                    multiline
                    disabled={Boolean(busy) || readonly}
                  />
                  <TextField
                    label="后果处原文（逐字引用正文）"
                    value={draft.consequenceQuote}
                    onChange={(value) => updateEvidence(check.chapterId, "consequenceQuote", value)}
                    testId={`settlement-evidence-${check.chapterId}-consequence`}
                    multiline
                    disabled={Boolean(busy) || readonly}
                  />
                </div>
              );
            })}
            {evidenceChecks.length > 0 ? (
              <p className="zz-muted">修改引文后请重新预演，确认无误再结算。</p>
            ) : null}
          </>
        ) : null}
        <TextField
          label="结算摘要（留空则由系统汇总）"
          value={summary}
          onChange={setSummary}
          testId="settlement-summary"
          multiline
          disabled={Boolean(busy) || readonly}
        />
      </div>
    </Dialog>
  );
}
