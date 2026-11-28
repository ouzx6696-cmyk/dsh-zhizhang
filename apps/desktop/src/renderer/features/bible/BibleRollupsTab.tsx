import React, { useState } from "react";
import { Plus } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog, Empty, Select } from "@zhizhang/ui/primitives";
import type { MemoryRollup } from "@zhizhang/fanqie/bible";
import { TextField } from "../workspace/TextField";

const C = DESKTOP_COPY;

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function toPos(raw: string, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export function BibleRollupsTab({
  rollups,
  readonly,
  busy,
  onUpsert,
}: {
  rollups: readonly MemoryRollup[];
  readonly: boolean;
  busy: boolean;
  onUpsert: (rollup: Omit<MemoryRollup, "provenance">) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"act" | "volume">("act");
  const [volume, setVolume] = useState("1");
  const [title, setTitle] = useState("");
  const [startCh, setStartCh] = useState("1");
  const [endCh, setEndCh] = useState("10");
  const [summary, setSummary] = useState("");
  const [turnsRaw, setTurnsRaw] = useState("");
  const [threadsRaw, setThreadsRaw] = useState("");

  const submit = async () => {
    if (!title.trim() || !summary.trim()) return;
    const volNum = toPos(volume, 1);
    const startChapter = toPos(startCh, 1);
    const endChapter = Math.max(startChapter, toPos(endCh, startChapter));
    await onUpsert({
      id: `rollup-${scope}-v${volNum}-${startChapter}-${endChapter}`,
      scope,
      volume: volNum,
      title: title.trim(),
      startChapter,
      endChapter,
      summary: summary.trim(),
      keyTurns: splitLines(turnsRaw),
      openThreads: splitLines(threadsRaw),
    });
    setOpen(false);
    setTitle("");
    setSummary("");
    setTurnsRaw("");
    setThreadsRaw("");
  };

  return (
    <div className="zz-bible-center__body" data-testid="bible-rollups-tab">
      <div className="zz-bible-toolbar">
        <p className="zz-muted">{C.memoryCenter.rollupsHint}</p>
        {!readonly ? (
          <Button
            size="sm"
            variant="primary"
            data-testid="rollup-add-btn"
            onClick={() => setOpen(true)}
          >
            <Plus size={13} aria-hidden="true" />
            {C.memoryCenter.addRollup}
          </Button>
        ) : null}
      </div>

      {rollups.length ? (
        <div className="zz-card-grid">
          {rollups.map((item) => (
            <article key={item.id} className="zz-entity-card" data-testid="rollup-card">
              <header className="zz-entity-card__head">
                <strong>{item.title}</strong>
                <span className="zz-meta-tag">
                  {item.scope === "volume"
                    ? C.memoryCenter.rollupScopeVolume
                    : C.memoryCenter.rollupScopeAct}
                </span>
              </header>
              <p className="zz-muted zz-tabular">
                {C.memoryCenter.rollupRange(item.startChapter, item.endChapter)}
              </p>
              <p>{item.summary}</p>
              {item.keyTurns.length ? (
                <div className="zz-rollup-meta">
                  <span>{C.memoryCenter.rollupTurnsHeading}</span>
                  <ul>
                    {item.keyTurns.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {item.openThreads.length ? (
                <div className="zz-rollup-meta">
                  <span>{C.memoryCenter.rollupThreadsHeading}</span>
                  <ul>
                    {item.openThreads.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : (
        <Empty title={C.memoryCenter.rollupsEmpty} description={C.memoryCenter.rollupsHint} />
      )}

      {open ? (
        <Dialog
          title={C.memoryCenter.addRollup}
          closeLabel={COPY.close}
          size="md"
          testId="rollup-dialog"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>{COPY.cancel}</Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={!title.trim() || !summary.trim()}
                data-testid="rollup-save-btn"
                onClick={() => void submit()}
              >
                {C.memoryCenter.rollupSave}
              </Button>
            </>
          }
        >
          <div className="zz-outline-form">
            <div className="zz-outline-form__row">
              <Select<"act" | "volume">
                label={C.memoryCenter.rollupScopeLabel}
                value={scope}
                options={[
                  { value: "act", label: C.memoryCenter.rollupScopeAct },
                  { value: "volume", label: C.memoryCenter.rollupScopeVolume },
                ]}
                onChange={setScope}
              />
              <TextField
                label={C.memoryCenter.rollupVolumeLabel}
                value={volume}
                onChange={setVolume}
                testId="rollup-field-volume"
              />
            </div>
            <div className="zz-outline-form__row">
              <TextField
                label={C.memoryCenter.rollupStartLabel}
                value={startCh}
                onChange={setStartCh}
                testId="rollup-field-start"
              />
              <TextField
                label={C.memoryCenter.rollupEndLabel}
                value={endCh}
                onChange={setEndCh}
                testId="rollup-field-end"
              />
            </div>
            <TextField
              label={C.memoryCenter.rollupTitleLabel}
              value={title}
              onChange={setTitle}
              testId="rollup-field-title"
              autoFocus
            />
            <TextField
              label={C.memoryCenter.rollupSummaryLabel}
              value={summary}
              onChange={setSummary}
              testId="rollup-field-summary"
              multiline
            />
            <TextField
              label={C.memoryCenter.rollupTurnsLabel}
              value={turnsRaw}
              onChange={setTurnsRaw}
              testId="rollup-field-turns"
              multiline
            />
            <TextField
              label={C.memoryCenter.rollupThreadsLabel}
              value={threadsRaw}
              onChange={setThreadsRaw}
              testId="rollup-field-threads"
              multiline
            />
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
