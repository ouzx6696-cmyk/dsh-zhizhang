import React from "react";
import { X } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import type { SkillSummaryView } from "@zhizhang/workbench/contract";
import type { ContextMention, FocusSelection } from "../../../shared/views";

export function ComposerAttachments({
  selectedSkill,
  selection,
  mentions,
  onClearSkill,
  onClearSelection,
  onRemoveMention,
}: {
  selectedSkill: string;
  selection?: FocusSelection;
  mentions?: ContextMention[];
  onClearSkill: () => void;
  onClearSelection: () => void;
  onRemoveMention: (mention: ContextMention) => void;
}) {
  if (!selectedSkill && !selection && (!mentions || mentions.length === 0)) return null;
  return (
    <div className="zz-composer__attachments">
      {selectedSkill ? (
        <span className="zz-attach-tag zz-attach-tag--skill" data-testid="agent-skill-chip">
          /{selectedSkill}
          <button type="button" aria-label={C.selection.clear} onClick={onClearSkill}>
            <X size={11} />
          </button>
        </span>
      ) : null}
      {selection ? (
        <span className="zz-attach-tag" data-testid="agent-selection-chip">
          {C.selection.attached(selection.text.length)}
          <button type="button" aria-label={C.selection.clear} onClick={onClearSelection}>
            <X size={11} />
          </button>
        </span>
      ) : null}
      {(mentions ?? []).map((m) => (
        <span key={`${m.kind}:${m.id}`} className="zz-attach-tag">
          @{m.label || m.id}
          <button type="button" aria-label={C.selection.clear} onClick={() => onRemoveMention(m)}>
            <X size={11} />
          </button>
        </span>
      ))}
    </div>
  );
}

export function ComposerSlashPopover({
  skills,
  activeIdx,
  onHover,
  onPick,
}: {
  skills: SkillSummaryView[];
  activeIdx: number;
  onHover: (idx: number) => void;
  onPick: (skill: SkillSummaryView) => void;
}) {
  return (
    <div className="zz-mention-popover zz-slash-popover" data-testid="agent-slash-popover">
      <strong>{C.agent.slashTitle}</strong>
      {skills.length ? (
        <ul>
          {skills.map((skill, idx) => (
            <li key={skill.id}>
              <button
                type="button"
                data-testid={`slash-skill-${skill.id}`}
                data-active={idx === activeIdx}
                onMouseEnter={() => onHover(idx)}
                onClick={() => onPick(skill)}
              >
                <span className="zz-slash-cmd">/{skill.command}</span>
                <span className="zz-slash-name">{skill.name}</span>
                <span className="zz-muted">{skill.description}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="zz-muted">{C.agent.slashEmpty}</p>
      )}
    </div>
  );
}

export function ComposerMentionPopover({
  candidates,
  onAdd,
}: {
  candidates: ContextMention[];
  onAdd: (mention: ContextMention) => void;
}) {
  return (
    <div className="zz-mention-popover" data-testid="agent-mention-popover">
      <strong>{C.cowriter.mentionTitle}</strong>
      {candidates.length ? (
        <ul>
          {candidates.map((item) => (
            <li key={`${item.kind}:${item.id}`}>
              <button type="button" onClick={() => onAdd(item)}>
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="zz-muted">{C.cowriter.mentionEmpty}</p>
      )}
    </div>
  );
}
