import React from "react";
import { Eye } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Select } from "@zhizhang/ui/primitives";
import type { RunSummary, Target } from "../../../shared/views";
import { TextField } from "../workspace/TextField";
import { ContextPreviewDialog } from "./ContextPreviewDialog";
import { WorkflowBriefFields } from "./WorkflowBriefFields";
import { kindLabel } from "./workflow-model";
import {
  cleanChapterTitle,
  FANQIE_TOOL_KINDS,
  REVISE_MODES,
  type ReviseMode,
  type StartKind,
} from "./workflow-request";
import { useWorkflowStartState } from "./useWorkflowStartState";

const C = DESKTOP_COPY;

export function WorkflowStartForm({
  target,
  onStarted,
}: {
  target: Target;
  onStarted: (run: RunSummary) => void;
}) {
  const s = useWorkflowStartState(target, onStarted);
  const chapterOptions = s.chapters.map((c, index) => ({
    value: c.id,
    label: C.workflow.chapterRef(index + 1, cleanChapterTitle(c.title, c.id)),
  }));
  const activeChapterLabel =
    chapterOptions.find((opt) => opt.value === s.chapter)?.label ?? s.chapter;
  const showNoteField = s.kind !== "fanqie.health" && s.kind !== "fanqie.ledger";
  const hasAdvanced =
    s.needsChapter ||
    (target.mode === "fanqie" && (s.kind === "fanqie.revise" || s.kind === "fanqie.chapter")) ||
    target.mode === "toutiao";

  return (
    <form
      className="zz-stack"
      data-testid="workflow-start-form"
      onSubmit={(event) => {
        event.preventDefault();
        void s.start();
      }}
    >
      {target.mode === "fanqie" ? (
        <>
          <div className="zz-kind-seg" role="group" aria-label={C.workflow.kindLabel}>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-write"
              aria-pressed={s.kind === "fanqie.chapter"}
              onClick={() => s.setKind("fanqie.chapter")}
            >
              {C.workflow.primaryWrite}
            </button>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-revise"
              aria-pressed={s.kind === "fanqie.revise"}
              onClick={() => s.setKind("fanqie.revise")}
            >
              {C.workflow.primaryRevise}
            </button>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-tools"
              aria-pressed={s.isToolKind}
              onClick={() => {
                if (!s.isToolKind) s.setKind("fanqie.review");
              }}
            >
              {C.workflow.primaryTools}
            </button>
          </div>
          {s.isToolKind ? (
            <Select<StartKind>
              label={C.workflow.moreToolsLabel}
              testId="workflow-kind"
              value={s.kind}
              options={FANQIE_TOOL_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))}
              onChange={s.setKind}
            />
          ) : null}
        </>
      ) : null}

      {s.needsChapter && activeChapterLabel ? (
        <p className="zz-workflow__target-hint" data-testid="workflow-target-hint">
          {C.workflow.currentTargetHint(activeChapterLabel)}
        </p>
      ) : null}

      {showNoteField ? (
        <TextField
          label={s.kind === "fanqie.book" ? C.create.premise : C.workflow.note}
          value={s.note}
          onChange={s.setNote}
          testId="workflow-note"
          multiline
          placeholder={
            s.kind === "fanqie.book"
              ? C.workflow.bookPremisePlaceholder
              : C.workflow.notePlaceholder
          }
        />
      ) : null}

      <div className="zz-workflow__actions">
        <Button
          type="submit"
          variant="strong"
          data-testid="workflow-start"
          loading={s.busy}
          disabled={!s.ready}
        >
          {C.workflow.start}
        </Button>
      </div>

      {hasAdvanced ? (
        <details
          className="zz-workflow__fold"
          data-testid="workflow-advanced-panel"
          open={s.briefOpen || s.filledBriefCount > 0 ? true : undefined}
        >
          <summary>{C.workflow.advancedOptions}</summary>
          <div className="zz-workflow__fold-body">
            {s.needsChapter ? (
              chapterOptions.length ? (
                <Select
                  label={C.workflow.chapter}
                  testId="workflow-chapter"
                  value={s.chapter}
                  placeholder={C.workflow.pickChapter}
                  options={chapterOptions}
                  onChange={s.setChapter}
                />
              ) : (
                <TextField
                  label={C.workflow.chapter}
                  value={s.chapter}
                  onChange={s.setChapter}
                  testId="workflow-chapter"
                  hint={C.fanqie.chapterIdHint}
                />
              )
            ) : null}

            {target.mode === "fanqie" && s.kind === "fanqie.revise" ? (
              <Select<ReviseMode>
                label={C.workflow.reviseModeLabel}
                testId="workflow-revise-mode"
                value={s.reviseMode}
                options={REVISE_MODES.map((m) => ({ value: m, label: C.workflow.reviseModes[m] }))}
                onChange={s.setReviseMode}
              />
            ) : null}

            {target.mode === "fanqie" && s.kind === "fanqie.chapter" ? (
              <WorkflowBriefFields
                continueFromExisting={s.continueFromExisting}
                continueAutoHint={s.continueAutoHint}
                golden={s.golden}
                briefOpen={s.briefOpen}
                briefGoal={s.briefGoal}
                briefBeats={s.briefBeats}
                briefKeep={s.briefKeep}
                briefAvoid={s.briefAvoid}
                filledBriefCount={s.filledBriefCount}
                prevChapterId={s.prevChapterId}
                prevCandidates={s.prevCandidates}
                previousCandidateId={s.previousCandidateId}
                onContinueChange={s.setContinueChange}
                onGoldenChange={s.setGolden}
                onBriefOpenChange={s.setBriefOpen}
                onBriefGoalChange={s.setBriefGoal}
                onBriefBeatsChange={s.setBriefBeats}
                onBriefKeepChange={s.setBriefKeep}
                onBriefAvoidChange={s.setBriefAvoid}
                onPreviousCandidateChange={s.setPreviousCandidateId}
              />
            ) : null}

            {target.mode === "toutiao" ? (
              <div className="zz-workflow__opts">
                <label className="zz-workflow__opt">
                  <input
                    type="checkbox"
                    data-testid="workflow-toutiao-multi"
                    checked={s.multiAngle}
                    onChange={(event) => s.setMultiAngle(event.target.checked)}
                  />
                  <span>{C.workflow.toutiaoMultiAngle}</span>
                </label>
              </div>
            ) : null}

            {target.mode === "fanqie" && s.needsChapter && s.chapter.trim() ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="workflow-context-preview"
                onClick={() => s.setPreviewOpen(true)}
              >
                <Eye size={14} aria-hidden="true" />
                {C.contextInspector.trigger}
              </Button>
            ) : null}
          </div>
        </details>
      ) : null}

      {s.previewOpen && target.mode === "fanqie" && s.chapter.trim() ? (
        <ContextPreviewDialog
          work={target.path}
          chapterId={s.chapter.trim()}
          note={s.note}
          continueFromExisting={s.continueFromExisting}
          previousCandidateId={s.previousCandidateId || undefined}
          brief={s.brief}
          onClose={() => s.setPreviewOpen(false)}
        />
      ) : null}
    </form>
  );
}
