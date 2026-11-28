import React from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Select } from "@zhizhang/ui/primitives";

export interface PrevCandidateOption {
  id: string;
  title: string;
  wordCount: number;
}

export interface WorkflowBriefFieldsProps {
  continueFromExisting: boolean;
  continueAutoHint: boolean;
  golden: boolean;
  briefOpen: boolean;
  briefGoal: string;
  briefBeats: string;
  briefKeep: string;
  briefAvoid: string;
  filledBriefCount: number;
  prevChapterId: string;
  prevCandidates: PrevCandidateOption[];
  previousCandidateId: string;
  onContinueChange: (checked: boolean) => void;
  onGoldenChange: (checked: boolean) => void;
  onBriefOpenChange: (open: boolean) => void;
  onBriefGoalChange: (value: string) => void;
  onBriefBeatsChange: (value: string) => void;
  onBriefKeepChange: (value: string) => void;
  onBriefAvoidChange: (value: string) => void;
  onPreviousCandidateChange: (value: string) => void;
}

export function WorkflowBriefFields({
  continueFromExisting,
  continueAutoHint,
  golden,
  briefOpen,
  briefGoal,
  briefBeats,
  briefKeep,
  briefAvoid,
  filledBriefCount,
  prevChapterId,
  prevCandidates,
  previousCandidateId,
  onContinueChange,
  onGoldenChange,
  onBriefOpenChange,
  onBriefGoalChange,
  onBriefBeatsChange,
  onBriefKeepChange,
  onBriefAvoidChange,
  onPreviousCandidateChange,
}: WorkflowBriefFieldsProps) {
  return (
    <>
      <div className="zz-workflow__opts">
        <label className="zz-workflow__opt">
          <input
            type="checkbox"
            data-testid="workflow-continue-existing"
            checked={continueFromExisting}
            onChange={(event) => onContinueChange(event.target.checked)}
          />
          <span>{C.workflow.continueFromExisting}</span>
        </label>
        {continueAutoHint ? (
          <p className="zz-workflow__auto-hint">{C.workflow.continueAutoHint}</p>
        ) : null}
        <label className="zz-workflow__opt">
          <input
            type="checkbox"
            data-testid="workflow-golden"
            checked={golden}
            onChange={(event) => onGoldenChange(event.target.checked)}
          />
          <span>{C.workflow.goldenChapter}</span>
        </label>
      </div>

      <details
        className="zz-workflow__fold"
        data-testid="workflow-brief-fold"
        open={briefOpen}
        onToggle={(event) => onBriefOpenChange(event.currentTarget.open)}
      >
        <summary>
          {filledBriefCount > 0 ? C.workflow.briefFilled(filledBriefCount) : C.workflow.briefToggle}
        </summary>
        <div className="zz-workflow__fold-body">
          <label className="zz-brief-field">
            <span>{C.cowriter.briefGoal}</span>
            <input
              type="text"
              className="zz-input"
              data-testid="workflow-brief-goal"
              value={briefGoal}
              onChange={(e) => onBriefGoalChange(e.target.value)}
            />
          </label>
          <label className="zz-brief-field">
            <span>{C.cowriter.briefBeats}</span>
            <textarea
              className="zz-textarea"
              data-testid="workflow-brief-beats"
              rows={2}
              value={briefBeats}
              onChange={(e) => onBriefBeatsChange(e.target.value)}
            />
          </label>
          <label className="zz-brief-field">
            <span>{C.cowriter.briefKeep}</span>
            <textarea
              className="zz-textarea"
              rows={2}
              value={briefKeep}
              onChange={(e) => onBriefKeepChange(e.target.value)}
            />
          </label>
          <label className="zz-brief-field">
            <span>{C.cowriter.briefAvoid}</span>
            <textarea
              className="zz-textarea"
              rows={2}
              value={briefAvoid}
              onChange={(e) => onBriefAvoidChange(e.target.value)}
            />
          </label>
        </div>
      </details>

      {prevCandidates.length > 0 ? (
        <details className="zz-workflow__fold" data-testid="workflow-advanced-fold">
          <summary>{C.workflow.advancedOptions}</summary>
          <div className="zz-workflow__fold-body">
            <Select
              label={C.workflow.previousCandidateLabel}
              testId="workflow-previous-candidate"
              value={previousCandidateId}
              options={[
                { value: "", label: C.workflow.previousCandidateFormal },
                ...prevCandidates.map((c) => ({
                  value: c.id,
                  label: C.workflow.previousCandidateOption(prevChapterId, c.title, c.wordCount),
                })),
              ]}
              onChange={onPreviousCandidateChange}
            />
          </div>
        </details>
      ) : null}
    </>
  );
}
