import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, CornerDownRight, Slash, Square } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import { PREF, readPref, writePref } from "@zhizhang/workbench/client";
import type { SkillSummaryView } from "@zhizhang/workbench/contract";
import type { ContextMention, Focus, Target } from "../../../shared/views";
import { steerAssistant, stopAssistant } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, scopeKey, useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import {
  ComposerAttachments,
  ComposerMentionPopover,
  ComposerSlashPopover,
} from "./ComposerPopovers";

const INPUT_MAX_HEIGHT = 200;

interface AgentComposerProps {
  target: Target;
  focus: Focus;
  chapters: readonly { id: string; title: string }[];
  busy: boolean;
  ready: boolean;
  where: string;
  onSend(text: string, skillCommand?: string): Promise<boolean>;
}

/** 输入草稿按作用目标暂存，在 AgentComposer 内闭环持有以免击键重渲染整个消息列表。 */
function useDraft(scope: string): [string, (value: string) => void] {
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

/** V4.0 Agent 指挥舱输入区：/ 技能键盘导航、@ 引用章节与设定实体、选区附着与执行中实时纠偏（Steer）。 */
export function AgentComposer({
  target,
  focus,
  chapters,
  busy,
  ready,
  where,
  onSend,
}: AgentComposerProps) {
  const [draft, setDraft] = useDraft(scopeKey(target));
  const [mentionForced, setMentionForced] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [slashForced, setSlashForced] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [activeSlashIdx, setActiveSlashIdx] = useState(0);
  const [skills, setSkills] = useState<SkillSummaryView[]>([]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedSkill, setSelectedSkill] = useState<string>("");
  const skillsRev = useDesktop((s) => s.revisions.skills);
  const bibleRev = useDesktop((s) => s.revisions.bible);
  const input = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let alive = true;
    desktop
      .workbench("skills.list", { mode: target.mode })
      .then((res) => alive && setSkills(res.skills))
      .catch(() => alive && setSkills([]));
    return () => {
      alive = false;
    };
  }, [target.mode, skillsRev]);

  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, INPUT_MAX_HEIGHT)}px`;
  }, [draft]);

  const slashMatch = /^\/([\w-]*)$/.exec(draft.trimStart());
  const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(draft);
  const slashOpen = !busy && (slashForced || (Boolean(slashMatch) && !slashDismissed));
  const mentionOpen =
    !busy &&
    !slashOpen &&
    target.mode === "fanqie" &&
    (mentionForced || (Boolean(mentionMatch) && !mentionDismissed));
  const slashQuery = (slashMatch?.[1] ?? "").toLowerCase();
  const mentionQuery = (mentionMatch?.[1] ?? "").toLowerCase();

  useEffect(() => {
    if (!mentionOpen || target.mode !== "fanqie") return;
    let alive = true;
    desktop
      .workbench("fanqie.bible.get", { work: target.path })
      .then((b) => {
        if (alive) setEntities(b.entities.map((e) => ({ id: e.id, name: e.name })));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mentionOpen, target.mode, target.path, bibleRev]);

  useEffect(() => {
    if (!slashOpen && !mentionOpen) return;
    const onDocDown = (event: MouseEvent) => {
      if (
        formRef.current &&
        event.target instanceof Node &&
        !formRef.current.contains(event.target)
      ) {
        setSlashForced(false);
        setSlashDismissed(true);
        setMentionForced(false);
        setMentionDismissed(true);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [slashOpen, mentionOpen]);

  const filteredSkills = useMemo(() => {
    if (!slashQuery) return skills;
    return skills.filter(
      (s) =>
        s.id.toLowerCase().includes(slashQuery) ||
        s.command.toLowerCase().includes(slashQuery) ||
        s.name.toLowerCase().includes(slashQuery) ||
        s.description.toLowerCase().includes(slashQuery),
    );
  }, [skills, slashQuery]);

  const mentionCandidates = useMemo(() => {
    const all: ContextMention[] = [
      ...chapters.map((ch) => ({
        kind: "chapter" as const,
        id: ch.id,
        label: ch.title ? `${ch.id} ${ch.title}` : ch.id,
      })),
      ...entities.map((en) => ({ kind: "entity" as const, id: en.id, label: en.name })),
    ];
    const filtered = mentionQuery
      ? all.filter(
          (m) =>
            m.id.toLowerCase().includes(mentionQuery) ||
            m.label.toLowerCase().includes(mentionQuery),
        )
      : all;
    return filtered.slice(0, 20);
  }, [chapters, entities, mentionQuery]);

  const safeSlashIdx = Math.min(activeSlashIdx, Math.max(0, filteredSkills.length - 1));

  const pickSkill = (skill: SkillSummaryView) => {
    setSelectedSkill(skill.id);
    setSlashForced(false);
    setSlashDismissed(false);
    if (slashMatch) setDraft("");
    input.current?.focus();
  };

  const addMention = (mention: ContextMention) => {
    const prev = desktopStore.get().focus;
    const existing = prev.mentions ?? [];
    if (!existing.some((m) => m.kind === mention.kind && m.id === mention.id)) {
      desktopStore.set({
        focus: { ...prev, mentions: [...existing.slice(-7), mention] },
      });
    }
    if (mentionMatch) {
      setDraft(draft.replace(/(?:^|\s)@([^\s@]*)$/, "").trimEnd());
    }
    setMentionForced(false);
    setMentionDismissed(true);
    input.current?.focus();
  };

  const removeMention = (mention: ContextMention) => {
    const prev = desktopStore.get().focus;
    const next = (prev.mentions ?? []).filter(
      (m) => !(m.kind === mention.kind && m.id === mention.id),
    );
    desktopStore.set({ focus: { ...prev, mentions: next.length ? next : undefined } });
  };

  const clearSelection = () => {
    const prev = desktopStore.get().focus;
    desktopStore.set({ focus: { ...prev, selection: undefined } });
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (busy) {
      if (!trimmed) return;
      const queued = await steerAssistant(trimmed).catch((e) => {
        notifyError(e);
        return false;
      });
      if (queued) setDraft("");
      return;
    }
    if (!ready) return;
    const inlineSlash = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    const skillCmd = selectedSkill || inlineSlash?.[1] || undefined;
    const skillObj = skillCmd
      ? skills.find((s) => s.id === skillCmd || s.command === skillCmd)
      : undefined;
    const promptText = trimmed || (skillObj ? C.agent.defaultSkillPrompt(skillObj.command) : "");
    if (!promptText) return;
    setSelectedSkill("");
    setSlashForced(false);
    setSlashDismissed(false);
    const ok = await onSend(promptText, skillObj?.id ?? skillCmd);
    if (ok && trimmed) setDraft("");
  };

  return (
    <form
      ref={formRef}
      className="zz-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      {where ? (
        <span className="zz-composer__where" data-testid="agent-where">
          {C.agent.where(where)}
        </span>
      ) : null}

      <ComposerAttachments
        selectedSkill={selectedSkill}
        selection={focus.selection}
        mentions={focus.mentions}
        onClearSkill={() => setSelectedSkill("")}
        onClearSelection={clearSelection}
        onRemoveMention={removeMention}
      />
      {slashOpen ? (
        <ComposerSlashPopover
          skills={filteredSkills}
          activeIdx={safeSlashIdx}
          onHover={setActiveSlashIdx}
          onPick={pickSkill}
        />
      ) : null}
      {mentionOpen ? (
        <ComposerMentionPopover candidates={mentionCandidates} onAdd={addMention} />
      ) : null}

      <textarea
        ref={input}
        className="zz-composer__input"
        data-testid="agent-input"
        aria-label={C.agent.input}
        placeholder={busy ? C.agent.steerPlaceholder : C.agent.placeholder}
        value={draft}
        rows={2}
        onChange={(event) => {
          setSlashDismissed(false);
          setMentionDismissed(false);
          setActiveSlashIdx(0);
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            setSlashForced(false);
            setSlashDismissed(true);
            setMentionForced(false);
            setMentionDismissed(true);
            return;
          }
          if (slashOpen && filteredSkills.length > 0) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActiveSlashIdx((idx) => (idx + 1) % filteredSkills.length);
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveSlashIdx((idx) => (idx - 1 + filteredSkills.length) % filteredSkills.length);
              return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              const chosen = filteredSkills[safeSlashIdx];
              if (chosen) pickSkill(chosen);
              return;
            }
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void handleSubmit();
          }
        }}
      />
      <div className="zz-composer__foot">
        <div className="zz-composer__tools">
          <Button
            size="xs"
            variant="ghost"
            aria-label={C.agent.slashTitle}
            title={C.agent.slashTitle}
            data-testid="agent-slash-btn"
            disabled={busy}
            onClick={() => {
              setMentionForced(false);
              setSlashDismissed(false);
              setSlashForced((v) => !v);
            }}
          >
            <Slash size={12} aria-hidden="true" />
          </Button>
          {target.mode === "fanqie" ? (
            <Button
              size="xs"
              variant="ghost"
              data-testid="agent-mention-btn"
              onClick={() => {
                setSlashForced(false);
                setMentionDismissed(false);
                setMentionForced((v) => !v);
              }}
            >
              <AtSign size={12} aria-hidden="true" />
              {C.cowriter.mentionBtn}
            </Button>
          ) : (
            <span className="zz-composer__hint">{C.agent.sendHint}</span>
          )}
        </div>
        <div className="zz-composer__actions">
          {busy ? (
            <>
              {draft.trim() ? (
                <Button size="xs" type="submit" variant="soft" data-testid="agent-steer">
                  <CornerDownRight size={12} aria-hidden="true" />
                  {C.agent.steerSend}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="danger"
                data-testid="agent-stop"
                onClick={() => stopAssistant().catch(notifyError)}
              >
                <Square size={11} aria-hidden="true" fill="currentColor" />
                {C.agent.stop}
              </Button>
            </>
          ) : (
            <Button
              size="xs"
              type="submit"
              variant="primary"
              data-testid="agent-send"
              disabled={(!draft.trim() && !selectedSkill) || !ready}
            >
              <ArrowUp size={13} aria-hidden="true" />
              {C.agent.send}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
