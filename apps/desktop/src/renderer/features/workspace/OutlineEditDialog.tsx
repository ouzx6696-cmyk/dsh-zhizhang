import React, { useState } from "react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog, Select } from "@zhizhang/ui/primitives";
import type { BookAct, BookVolume, ChapterOutlineItem } from "@zhizhang/fanqie";
import type { ChapterRhythmIntent } from "@zhizhang/fanqie/studio";
import { TextField } from "./TextField";

const C = DESKTOP_COPY;

export type OutlineEditTarget =
  | { kind: "volume"; value: BookVolume; isNew: boolean }
  | { kind: "act"; volume: number; value: BookAct; isNew: boolean }
  | { kind: "chapter"; value: ChapterOutlineItem; isNew: boolean };

function splitTags(raw: string): string[] {
  return raw
    .split(/[,\uFF0C\u3001;\uFF1B\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function toPositiveInt(raw: string, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

export function OutlineEditDialog({
  target,
  busy,
  onSaveVolume,
  onSaveAct,
  onSaveChapter,
  onDelete,
  onClose,
}: {
  target: OutlineEditTarget;
  busy: boolean;
  onSaveVolume: (volume: BookVolume) => void;
  onSaveAct: (volume: number, act: BookAct) => void;
  onSaveChapter: (chapter: ChapterOutlineItem) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [volNum, setVolNum] = useState(
    target.kind === "volume"
      ? String(target.value.volume)
      : target.kind === "chapter"
        ? String(target.value.volume ?? 1)
        : String(target.volume),
  );
  const [title, setTitle] = useState(target.value.title);
  const [summary, setSummary] = useState(
    target.kind === "volume"
      ? target.value.summary
      : target.kind === "chapter"
        ? target.value.synopsis
        : target.value.goal,
  );
  const [startCh, setStartCh] = useState(
    target.kind === "volume"
      ? String(target.value.startChapter)
      : target.kind === "act"
        ? String(target.value.startChapter ?? 1)
        : String(target.value.position),
  );
  const [endCh, setEndCh] = useState(
    target.kind === "volume"
      ? String(target.value.endChapter)
      : target.kind === "act"
        ? String(target.value.endChapter ?? 10)
        : String(target.value.position),
  );
  const [extraA, setExtraA] = useState(
    target.kind === "volume"
      ? (target.value.entryCondition ?? "")
      : target.kind === "act"
        ? (target.value.escalation ?? "")
        : target.value.conflict,
  );
  const [extraB, setExtraB] = useState(
    target.kind === "volume"
      ? (target.value.exitGoal ?? "")
      : target.kind === "act"
        ? (target.value.climax ?? "")
        : target.value.hook,
  );
  const [emotion, setEmotion] = useState(
    target.kind === "chapter" ? (target.value.emotionBeat ?? "") : "",
  );
  const [rhythm, setRhythm] = useState<string>(
    target.kind === "chapter" ? (target.value.rhythmIntent ?? "") : "",
  );
  const [entitiesRaw, setEntitiesRaw] = useState(
    target.kind === "chapter" ? (target.value.involvedEntities ?? []).join(", ") : "",
  );
  const [threadsRaw, setThreadsRaw] = useState(
    target.kind === "chapter" ? (target.value.payoffThreads ?? []).join(", ") : "",
  );
  const [hookTrigger, setHookTrigger] = useState(
    target.kind === "act" ? (target.value.hookTrigger ?? "") : "",
  );
  const [antagonistAgenda, setAntagonistAgenda] = useState(
    target.kind === "act" ? (target.value.antagonistAgenda ?? "") : "",
  );
  const [focalMinorCast, setFocalMinorCast] = useState(
    target.kind === "act" ? (target.value.focalMinorCast ?? "") : "",
  );
  const [stateLockIn, setStateLockIn] = useState(
    target.kind === "act" ? (target.value.stateLockIn ?? "") : "",
  );
  const [stateLockOut, setStateLockOut] = useState(
    target.kind === "act" ? (target.value.stateLockOut ?? "") : "",
  );

  const dialogTitle =
    target.kind === "volume"
      ? C.outlineBoard.editVolume
      : target.kind === "act"
        ? C.outlineBoard.editAct
        : C.outlineBoard.editChapterOutline;

  const submit = () => {
    if (!title.trim()) return;
    if (target.kind === "volume") {
      const startChapter = toPositiveInt(startCh, 1);
      const endChapter = Math.max(startChapter, toPositiveInt(endCh, startChapter));
      onSaveVolume({
        ...target.value,
        volume: toPositiveInt(volNum, target.value.volume),
        title: title.trim(),
        summary: summary.trim(),
        startChapter,
        endChapter,
        ...(extraA.trim() ? { entryCondition: extraA.trim() } : { entryCondition: undefined }),
        ...(extraB.trim() ? { exitGoal: extraB.trim() } : { exitGoal: undefined }),
      });
      return;
    }
    if (target.kind === "act") {
      const startChapter = toPositiveInt(startCh, 1);
      const endChapter = Math.max(startChapter, toPositiveInt(endCh, startChapter));
      onSaveAct(target.volume, {
        ...target.value,
        title: title.trim(),
        goal: summary.trim(),
        startChapter,
        endChapter,
        ...(extraA.trim() ? { escalation: extraA.trim() } : { escalation: undefined }),
        ...(extraB.trim() ? { climax: extraB.trim() } : { climax: undefined }),
        ...(hookTrigger.trim() ? { hookTrigger: hookTrigger.trim() } : { hookTrigger: undefined }),
        ...(antagonistAgenda.trim()
          ? { antagonistAgenda: antagonistAgenda.trim() }
          : { antagonistAgenda: undefined }),
        ...(focalMinorCast.trim()
          ? { focalMinorCast: focalMinorCast.trim() }
          : { focalMinorCast: undefined }),
        ...(stateLockIn.trim() ? { stateLockIn: stateLockIn.trim() } : { stateLockIn: undefined }),
        ...(stateLockOut.trim()
          ? { stateLockOut: stateLockOut.trim() }
          : { stateLockOut: undefined }),
      });
      return;
    }
    const entities = splitTags(entitiesRaw);
    const threads = splitTags(threadsRaw);
    const rhythmIntent: ChapterRhythmIntent | undefined =
      rhythm === "short_cliff" || rhythm === "steady" || rhythm === "buildup" || rhythm === "climax"
        ? rhythm
        : undefined;
    onSaveChapter({
      ...target.value,
      position: toPositiveInt(startCh, target.value.position),
      volume: toPositiveInt(volNum, target.value.volume ?? 1),
      title: title.trim(),
      synopsis: summary.trim(),
      conflict: extraA.trim(),
      hook: extraB.trim(),
      ...(rhythmIntent ? { rhythmIntent } : { rhythmIntent: undefined }),
      ...(emotion.trim() ? { emotionBeat: emotion.trim() } : { emotionBeat: undefined }),
      ...(entities.length ? { involvedEntities: entities } : { involvedEntities: undefined }),
      ...(threads.length ? { payoffThreads: threads } : { payoffThreads: undefined }),
    });
  };

  return (
    <Dialog
      title={dialogTitle}
      closeLabel={COPY.close}
      size="md"
      testId="outline-edit-dialog"
      onClose={onClose}
      footer={
        <>
          {!target.isNew && onDelete ? (
            <Button variant="ghost" disabled={busy} onClick={onDelete}>
              {C.outlineBoard.delete}
            </Button>
          ) : null}
          <Button onClick={onClose}>{COPY.cancel}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!title.trim()}
            data-testid="outline-edit-save"
            onClick={submit}
          >
            {C.outlineBoard.save}
          </Button>
        </>
      }
    >
      <div className="zz-outline-form">
        <div className="zz-outline-form__row">
          {target.kind === "volume" ? (
            <TextField
              label={C.outlineBoard.fieldVolumeNum}
              value={volNum}
              onChange={setVolNum}
              testId="outline-field-volume"
            />
          ) : target.kind === "chapter" ? (
            <>
              <TextField
                label={C.outlineBoard.fieldPosition}
                value={startCh}
                onChange={setStartCh}
                testId="outline-field-position"
              />
              <TextField
                label={C.outlineBoard.fieldVolumeNum}
                value={volNum}
                onChange={setVolNum}
                testId="outline-field-volume"
              />
            </>
          ) : null}
          {target.kind !== "chapter" ? (
            <>
              <TextField
                label={C.outlineBoard.fieldStartChapter}
                value={startCh}
                onChange={setStartCh}
                testId="outline-field-start"
              />
              <TextField
                label={C.outlineBoard.fieldEndChapter}
                value={endCh}
                onChange={setEndCh}
                testId="outline-field-end"
              />
            </>
          ) : null}
        </div>
        <TextField
          label={C.outlineBoard.fieldTitle}
          value={title}
          onChange={setTitle}
          testId="outline-field-title"
          autoFocus
        />
        <TextField
          label={
            target.kind === "volume"
              ? C.outlineBoard.fieldSummary
              : target.kind === "act"
                ? C.outlineBoard.fieldGoal
                : C.outlineBoard.fieldSynopsis
          }
          value={summary}
          onChange={setSummary}
          testId="outline-field-summary"
          multiline
        />
        <TextField
          label={
            target.kind === "volume"
              ? C.outlineBoard.entryCondition
              : target.kind === "act"
                ? C.outlineBoard.fieldEscalation
                : C.outlineBoard.fieldConflict
          }
          value={extraA}
          onChange={setExtraA}
          testId="outline-field-extra-a"
        />
        <TextField
          label={
            target.kind === "volume"
              ? C.outlineBoard.exitGoal
              : target.kind === "act"
                ? C.outlineBoard.fieldClimax
                : C.outlineBoard.fieldHook
          }
          value={extraB}
          onChange={setExtraB}
          testId="outline-field-extra-b"
        />
        {target.kind === "act" ? (
          <details className="zz-act-wall-details">
            <summary>{C.outlineBoard.actWallSection}</summary>
            <div className="zz-outline-form">
              <TextField
                label={C.outlineBoard.fieldHookTrigger}
                value={hookTrigger}
                onChange={setHookTrigger}
                testId="outline-field-hook-trigger"
              />
              <TextField
                label={C.outlineBoard.fieldAntagonistAgenda}
                value={antagonistAgenda}
                onChange={setAntagonistAgenda}
                testId="outline-field-antagonist-agenda"
              />
              <TextField
                label={C.outlineBoard.fieldFocalMinorCast}
                value={focalMinorCast}
                onChange={setFocalMinorCast}
                testId="outline-field-focal-minor-cast"
              />
              <TextField
                label={C.outlineBoard.fieldStateLockIn}
                value={stateLockIn}
                onChange={setStateLockIn}
                testId="outline-field-state-lock-in"
              />
              <TextField
                label={C.outlineBoard.fieldStateLockOut}
                value={stateLockOut}
                onChange={setStateLockOut}
                testId="outline-field-state-lock-out"
              />
            </div>
          </details>
        ) : null}
        {target.kind === "chapter" ? (
          <>
            <Select
              label={C.outlineBoard.fieldRhythmIntent}
              value={rhythm}
              testId="outline-field-rhythm"
              options={[
                { value: "", label: C.outlineBoard.rhythmAuto },
                { value: "short_cliff", label: C.outlineBoard.rhythmShortCliff },
                { value: "steady", label: C.outlineBoard.rhythmSteady },
                { value: "buildup", label: C.outlineBoard.rhythmBuildup },
                { value: "climax", label: C.outlineBoard.rhythmClimax },
              ]}
              onChange={setRhythm}
            />
            <TextField
              label={C.outlineBoard.fieldEmotionBeat}
              value={emotion}
              onChange={setEmotion}
              testId="outline-field-emotion"
            />
            <TextField
              label={C.outlineBoard.fieldEntities}
              value={entitiesRaw}
              onChange={setEntitiesRaw}
              testId="outline-field-entities"
            />
            <TextField
              label={C.outlineBoard.fieldThreads}
              value={threadsRaw}
              onChange={setThreadsRaw}
              testId="outline-field-threads"
            />
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
