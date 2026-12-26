import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, AtSign, CornerDownRight, Slash, Square } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import type { SkillSummaryView } from "../../../shared/contract/index.js";
import { FANQIE_TASKS } from "@zhizhang/fanqie/schemas";
import type { ContextMention } from "../../../shared/views";
import { addFocusMention, steerAssistant, stopAssistant } from "../../state/controller";
import { getCachedBible, getCachedSkills } from "../../state/resourceCache";
import { desktopStore, scopeKey, useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import {
  ComposerAttachments,
  ComposerMentionPopover,
  ComposerSlashPopover,
  useComposerDraft,
  type AgentComposerProps,
} from "./ComposerPopovers";

/** 创作搭档输入区：/ 技能与 @ 引用键盘导航、选区附着与执行中实时纠偏（Steer）。 */
type PopoverState = {
  forced: "none" | "slash" | "mention";
  dismissed: boolean;
  idx: number;
};

const POPOVER_IDLE: PopoverState = { forced: "none", dismissed: false, idx: 0 };

const SUPPORTS_FIELD_SIZING =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("field-sizing", "content");

export function AgentComposer({
  target,
  focus,
  chapters,
  busy,
  ready,
  where,
  onSend,
}: AgentComposerProps) {
  const targetScope = scopeKey(target);
  const [draft, setDraft] = useComposerDraft(targetScope);
  const [popover, setPopover] = useState<PopoverState>(POPOVER_IDLE);
  const [skills, setSkills] = useState<SkillSummaryView[]>([]);
  const taskSkills = useMemo<SkillSummaryView[]>(() => {
    if (target.mode !== "fanqie") return [];
    const available = new Set(
      skills.filter((skill) => skill.enabled !== false).map((skill) => skill.id),
    );
    return Object.values(FANQIE_TASKS)
      .filter((task) => available.has(task.skillId))
      .map((task) => ({
        id: task.id,
        name: task.request,
        command: task.id,
        description: task.deliverable,
        mode: "fanqie",
        phase: task.phase,
        styleOverlay: false,
        references: [...task.requiredDocs],
        source: "builtin",
        enabled: true,
      }));
  }, [target.mode, skills]);
  const visibleSkills = useMemo(() => {
    if (target.mode !== "fanqie") return skills;
    const taskIds = new Set<string>(Object.values(FANQIE_TASKS).map((task) => task.id));
    const taskSkillIds = new Set<string>(Object.values(FANQIE_TASKS).map((task) => task.skillId));
    return skills.filter(
      (skill) =>
        !(
          skill.source === "builtin" &&
          (taskIds.has(skill.command.toLowerCase()) || taskSkillIds.has(skill.id))
        ),
    );
  }, [target.mode, skills]);
  const allSkills = useMemo(() => [...taskSkills, ...visibleSkills], [taskSkills, visibleSkills]);
  const [entities, setEntities] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedSkill, setSelectedSkill] = useState<string>("");

  useEffect(() => {
    setSelectedSkill("");
    setPopover(POPOVER_IDLE);
  }, [targetScope]);
  const skillsRev = useDesktop((s) => s.revisions.skills);
  const bibleRev = useDesktop((s) => s.revisions.bible);
  const input = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useLayoutEffect(() => {
    if (SUPPORTS_FIELD_SIZING) return;
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(200, Math.max(36, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    let alive = true;
    getCachedSkills(target.mode)
      .then((res) => alive && setSkills(res.skills.filter((s) => s.enabled !== false)))
      .catch(() => alive && setSkills([]));
    return () => {
      alive = false;
    };
  }, [target.mode, skillsRev]);

  const slashMatch = /^\/([\w-]*)$/.exec(draft.trimStart());
  const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(draft);
  const slashOpen =
    !busy && (popover.forced === "slash" || (Boolean(slashMatch) && !popover.dismissed));
  const mentionOpen =
    !busy &&
    !slashOpen &&
    target.mode === "fanqie" &&
    (popover.forced === "mention" || (Boolean(mentionMatch) && !popover.dismissed));
  const slashQuery = (slashMatch?.[1] ?? "").toLowerCase();
  const mentionQuery = (mentionMatch?.[1] ?? "").toLowerCase();

  useEffect(() => {
    if (!mentionOpen || target.mode !== "fanqie") return;
    let alive = true;
    getCachedBible(target.path)
      .then((b) => {
        if (alive) setEntities(b.entities.map((e) => ({ id: e.id, name: e.name })));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [mentionOpen, target.mode, target.path, bibleRev]);

  const closePopovers = () => setPopover({ forced: "none", dismissed: true, idx: 0 });

  useEffect(() => {
    if (!slashOpen && !mentionOpen) return;
    const onDocDown = (event: MouseEvent) => {
      if (
        formRef.current &&
        event.target instanceof Node &&
        !formRef.current.contains(event.target)
      )
        closePopovers();
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [slashOpen, mentionOpen]);

  const filteredSkills = useMemo(() => {
    if (!slashQuery) return allSkills;
    return allSkills.filter(
      (s) =>
        s.id.toLowerCase().includes(slashQuery) ||
        s.command.toLowerCase().includes(slashQuery) ||
        s.name.toLowerCase().includes(slashQuery) ||
        s.description.toLowerCase().includes(slashQuery),
    );
  }, [allSkills, slashQuery]);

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

  const safeSlashIdx = Math.min(popover.idx, Math.max(0, filteredSkills.length - 1));
  const safeMentionIdx = Math.min(popover.idx, Math.max(0, mentionCandidates.length - 1));
  const selectedSkillLabel =
    allSkills.find((s) => s.id === selectedSkill || s.command === selectedSkill)?.name ??
    selectedSkill;

  const pickSkill = (skill: SkillSummaryView) => {
    setSelectedSkill(skill.id);
    setPopover(POPOVER_IDLE);
    if (slashMatch) setDraft("");
    input.current?.focus();
  };

  const addMention = (mention: ContextMention) => {
    addFocusMention(mention);
    if (mentionMatch) {
      setDraft(draft.replace(/(?:^|\s)@([^\s@]*)$/, "").trimEnd());
    }
    closePopovers();
    input.current?.focus();
  };

  const removeMention = (mention: ContextMention) =>
    desktopStore.set((s) => {
      const next = (s.focus.mentions ?? []).filter(
        (m) => !(m.kind === mention.kind && m.id === mention.id),
      );
      return { focus: { ...s.focus, mentions: next.length ? next : undefined } };
    });

  const clearSelection = () =>
    desktopStore.set((s) => ({ focus: { ...s.focus, selection: undefined } }));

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
      ? allSkills.find((s) => s.id === skillCmd || s.command === skillCmd)
      : undefined;
    const promptText = trimmed || (skillObj ? C.agent.defaultSkillPrompt(skillObj.command) : "");
    if (!promptText) return;
    setSelectedSkill("");
    setPopover(POPOVER_IDLE);
    // 发送 command 而不是内部 id：兼容用户从旧技能条目进入 /review、/write 时
    // 仍命中任务路由与其必读资料。后端会优先使用同命令的用户技能。
    const ok = await onSend(promptText, skillObj?.command || skillObj?.id || skillCmd);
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
        dirty={Boolean(focus.dirty)}
        selectedSkill={selectedSkill}
        selectedSkillLabel={selectedSkillLabel}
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
          onHover={(idx) => setPopover((p) => ({ ...p, idx }))}
          onPick={pickSkill}
        />
      ) : null}
      {mentionOpen ? (
        <ComposerMentionPopover
          candidates={mentionCandidates}
          activeIdx={safeMentionIdx}
          onHover={(idx) => setPopover((p) => ({ ...p, idx }))}
          onAdd={addMention}
        />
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
          setPopover((p) => ({ ...p, dismissed: false, idx: 0 }));
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            closePopovers();
            return;
          }
          const navList =
            slashOpen && filteredSkills.length > 0
              ? {
                  len: filteredSkills.length,
                  pick: () => {
                    const chosen = filteredSkills[safeSlashIdx];
                    if (chosen) pickSkill(chosen);
                  },
                }
              : mentionOpen && mentionCandidates.length > 0
                ? {
                    len: mentionCandidates.length,
                    pick: () => {
                      const chosen = mentionCandidates[safeMentionIdx];
                      if (chosen) addMention(chosen);
                    },
                  }
                : null;
          if (navList) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const delta = event.key === "ArrowDown" ? 1 : navList.len - 1;
              setPopover((p) => ({ ...p, idx: (p.idx + delta) % navList.len }));
              return;
            }
            if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
              event.preventDefault();
              navList.pick();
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
              setPopover((p) => ({
                forced: p.forced === "slash" ? "none" : "slash",
                dismissed: false,
                idx: 0,
              }));
              input.current?.focus();
            }}
          >
            <Slash size={12} aria-hidden="true" />
          </Button>
          {target.mode === "fanqie" ? (
            <>
              <Button
                size="xs"
                variant="ghost"
                data-testid="agent-mention-btn"
                onClick={() => {
                  setPopover((p) => ({
                    forced: p.forced === "mention" ? "none" : "mention",
                    dismissed: false,
                    idx: 0,
                  }));
                  input.current?.focus();
                }}
              >
                <AtSign size={12} aria-hidden="true" />
                {C.cowriter.mentionBtn}
              </Button>
              <span className="zz-composer__hint">{C.agent.sendHint}</span>
            </>
          ) : (
            <span className="zz-composer__hint">{C.agent.sendHintToutiao}</span>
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
