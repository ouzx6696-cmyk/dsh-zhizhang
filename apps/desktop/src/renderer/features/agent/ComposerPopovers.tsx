import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { PREF, readPref, writePref } from "../writing/prefs";
import type { SkillSummaryView } from "../../../shared/contract/index.js";
import type { ContextMention, Focus, FocusSelection, Target } from "../../../shared/views";

export interface AgentComposerProps {
  target: Target;
  focus: Focus;
  chapters: readonly { id: string; title: string }[];
  busy: boolean;
  ready: boolean;
  where: string;
  onSend(text: string, skillCommand?: string): Promise<boolean>;
}

/** 输入草稿按作用目标暂存，在 AgentComposer 内闭环持有以免击键重渲染整个消息列表。 */
export function useComposerDraft(scope: string): [string, (value: string) => void] {
  const key = PREF.agentDraft + scope;
  const [draft, setDraft] = useState(() => readPref(key));
  useEffect(() => setDraft(readPref(key)), [key]);
  return [
    draft,
    (value: string) => {
      setDraft(value);
      writePref(key, value);
    },
  ];
}

export function ComposerAttachments({
  dirty,
  selectedSkill,
  selectedSkillLabel,
  selection,
  mentions,
  onClearSkill,
  onClearSelection,
  onRemoveMention,
}: {
  dirty?: boolean;
  selectedSkill: string;
  selectedSkillLabel?: string;
  selection?: FocusSelection;
  mentions?: ContextMention[];
  onClearSkill: () => void;
  onClearSelection: () => void;
  onRemoveMention: (mention: ContextMention) => void;
}) {
  if (!dirty && !selectedSkill && !selection && (!mentions || mentions.length === 0)) return null;
  return (
    <>
      {dirty ? (
        <div className="zz-composer__dirty" data-testid="composer-dirty-notice">
          <AlertCircle size={12} aria-hidden="true" />
          <span>{C.agent.dirtyWarning}</span>
        </div>
      ) : null}
      {selectedSkill || selection || (mentions && mentions.length > 0) ? (
        <div className="zz-composer__attachments">
          {selectedSkill ? (
            <span className="zz-attach-tag zz-attach-tag--skill" data-testid="agent-skill-chip">
              {selectedSkillLabel || `/${selectedSkill}`}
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
              <button
                type="button"
                aria-label={C.selection.clear}
                onClick={() => onRemoveMention(m)}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </>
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
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('button[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, skills.length]);
  return (
    <div className="zz-mention-popover zz-slash-popover" data-testid="agent-slash-popover">
      <strong>{C.agent.slashTitle}</strong>
      {skills.length ? (
        <ul ref={listRef}>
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
                {skill.phase && C.agent.phaseLabel(skill.phase) ? (
                  <span className="zz-slash-phase" data-phase={skill.phase}>
                    {C.agent.phaseLabel(skill.phase)}
                  </span>
                ) : null}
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
  activeIdx,
  onHover,
  onAdd,
}: {
  candidates: ContextMention[];
  activeIdx: number;
  onHover: (idx: number) => void;
  onAdd: (mention: ContextMention) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('button[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIdx, candidates.length]);
  return (
    <div className="zz-mention-popover" data-testid="agent-mention-popover">
      <strong>{C.cowriter.mentionTitle}</strong>
      {candidates.length ? (
        <ul ref={listRef}>
          {candidates.map((item, idx) => (
            <li key={`${item.kind}:${item.id}`}>
              <button
                type="button"
                data-active={idx === activeIdx}
                onMouseEnter={() => onHover(idx)}
                onClick={() => onAdd(item)}
              >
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
