import { WritingProfileFields } from "./WritingProfileFields";
import type { WritingProfile } from "@zhizhang/fanqie/schemas";
import React, { useEffect, useMemo, useState } from "react";
import { CalendarClock, Sparkles } from "lucide-react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Dialog, Empty, Select, StatusChip } from "@zhizhang/ui/primitives";
import { statusChipTone, statusLabel } from "@zhizhang/ui/status";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { Bible } from "@zhizhang/fanqie/bible";
import { computeWorkLifecyclePulse } from "@zhizhang/fanqie/studio";
import type { ChapterRowView, SerialBufferMetrics } from "@zhizhang/fanqie/view";
import { notifyError } from "../../format";
import { desktop } from "../../state/desktop";
import { getCachedBible } from "../../state/resourceCache";
import { useDesktop } from "../../state/store";
import { TextField } from "./TextField";

const SKILL_SLASH_COMMAND: Record<string, string> = {
  "takeover-book": "takeover",
  "extract-ledger": "ledger",
  "book-health": "health",
  "write-chapter": "write",
  "plan-outline": "plan-outline",
};

/** 大纲看板顶部：发布进度/存稿续航胶囊 + 非侵入式生命周期脉搏提示条 + 发布设置弹窗。 */
export function BoardPulseBar({
  workPath,
  chapters,
  writing,
  buffer,
  volumesCount,
  readonly,
  onTriggerSkill,
}: {
  workPath: string;
  chapters: readonly ChapterRowView[];
  writing?: WritingProfile;
  buffer?: SerialBufferMetrics;
  volumesCount: number;
  readonly: boolean;
  onTriggerSkill: (skill: string, prompt: string) => void;
}) {
  const bibleRev = useDesktop((s) => s.revisions.bible);
  const [bible, setBible] = useState<Bible | undefined>(undefined);
  const [publishedThrough, setPublishedThrough] = useState<string | undefined>(
    buffer?.publishedThrough ?? undefined,
  );
  const [dailyTargetChars, setDailyTargetChars] = useState<number>(
    buffer?.dailyTargetChars ?? 4000,
  );
  const [profilePatch, setProfilePatch] = useState<WritingProfile>({});
  const [editing, setEditing] = useState(false);
  const [showAllReminders, setShowAllReminders] = useState(false);
  const [pubInput, setPubInput] = useState("");
  const [dailyInput, setDailyInput] = useState("4000");
  const [saving, setSaving] = useState(false);
  const guard = useRequestGuard(workPath);

  useEffect(() => {
    setPublishedThrough(buffer?.publishedThrough ?? undefined);
    if (buffer?.dailyTargetChars) setDailyTargetChars(buffer.dailyTargetChars);
  }, [buffer?.publishedThrough, buffer?.dailyTargetChars]);

  useEffect(() => {
    const isCurrent = guard();
    getCachedBible(workPath)
      .then((b) => {
        if (isCurrent()) setBible(b);
      })
      .catch(() => undefined);
  }, [workPath, bibleRev, guard]);

  const pulse = useMemo(
    () =>
      computeWorkLifecyclePulse({
        chapters,
        publishedThrough,
        dailyTargetChars,
        voiceSamplesCount: bible?.style.voiceSamples.length ?? 0,
        hotState: bible?.hotState,
        threads: bible?.threads,
        volumesCount,
      }),
    [chapters, publishedThrough, dailyTargetChars, bible, volumesCount],
  );

  const openEditor = () => {
    const raw = (publishedThrough ?? "").trim();
    const matched =
      chapters.find((c) => c.id === raw) ??
      (/^\d+$/.test(raw) ? chapters.find((c) => c.position === Number(raw)) : undefined);
    setPubInput(matched ? matched.id : raw);
    setDailyInput(String(dailyTargetChars));
    setProfilePatch({});
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const parsedDaily = Number.parseInt(dailyInput, 10);
      const nextDaily =
        Number.isFinite(parsedDaily) && parsedDaily >= 500 && parsedDaily <= 50000
          ? parsedDaily
          : 4000;
      const nextPub = pubInput.trim();
      const updated = await desktop.workbench("fanqie.work.settings", {
        work: workPath,
        ...(Object.keys(profilePatch).length ? { writing: profilePatch } : {}),
        publishedThrough: nextPub,
        dailyTargetChars: nextDaily,
      });
      setPublishedThrough(updated.publishedThrough);
      setDailyTargetChars(updated.dailyTargetChars ?? nextDaily);
      setEditing(false);
      notify({ tone: "success", text: C.outlineBoard.publishSaved });
    } catch (err) {
      notifyError(err);
    } finally {
      setSaving(false);
    }
  };

  const topReminder = pulse.reminders[0];
  const extraReminders = pulse.reminders.slice(1);

  return (
    <div className="zz-board-pulse" data-testid="board-pulse">
      <div className="zz-board-pulse__runway">
        <span className="zz-muted zz-tabular zz-board-pulse__badge">
          <CalendarClock size={13} aria-hidden="true" />
          {C.outlineBoard.runwayBadge(
            pulse.publishedPosition,
            pulse.bufferChapters,
            pulse.runwayDays,
          )}
        </span>
        {!readonly ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="board-publish-settings"
            onClick={openEditor}
          >
            {C.outlineBoard.publishSettings}
          </Button>
        ) : null}
      </div>

      {topReminder ? (
        <div className="zz-board-pulse__reminders">
          <div className="zz-board-pulse__reminder" data-testid="board-pulse-reminder">
            <span className="zz-board-pulse__text">
              <strong>{topReminder.label}</strong>
              <span className="zz-muted">{topReminder.detail}</span>
            </span>
            <div className="zz-row">
              {extraReminders.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  data-testid="board-pulse-more"
                  onClick={() => setShowAllReminders((v) => !v)}
                >
                  {showAllReminders
                    ? C.outlineBoard.pulseCollapse
                    : C.outlineBoard.pulseMoreCount(extraReminders.length)}
                </Button>
              ) : null}
              {!readonly && topReminder.kind !== "voice_lock" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    onTriggerSkill(
                      topReminder.suggestedSkill,
                      `/${SKILL_SLASH_COMMAND[topReminder.suggestedSkill] ?? topReminder.suggestedSkill} ${topReminder.detail}`,
                    )
                  }
                >
                  <Sparkles size={12} aria-hidden="true" />
                  {C.outlineBoard.pulseAction}
                </Button>
              ) : null}
            </div>
          </div>
          {showAllReminders
            ? extraReminders.map((rem, idx) => (
                <div key={`${rem.kind}-${idx}`} className="zz-board-pulse__reminder">
                  <span className="zz-board-pulse__text">
                    <strong>{rem.label}</strong>
                    <span className="zz-muted">{rem.detail}</span>
                  </span>
                  {!readonly && rem.kind !== "voice_lock" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onTriggerSkill(
                          rem.suggestedSkill,
                          `/${SKILL_SLASH_COMMAND[rem.suggestedSkill] ?? rem.suggestedSkill} ${rem.detail}`,
                        )
                      }
                    >
                      <Sparkles size={12} aria-hidden="true" />
                      {C.outlineBoard.pulseAction}
                    </Button>
                  ) : null}
                </div>
              ))
            : null}
        </div>
      ) : null}

      {editing ? (
        <Dialog
          title={C.outlineBoard.publishSettingsTitle}
          closeLabel={COPY.close}
          size="sm"
          testId="publish-settings-dialog"
          onClose={() => setEditing(false)}
          footer={
            <>
              <Button onClick={() => setEditing(false)}>{COPY.cancel}</Button>
              <Button
                variant="primary"
                loading={saving}
                data-testid="publish-settings-save"
                onClick={() => void save()}
              >
                {C.outlineBoard.save}
              </Button>
            </>
          }
        >
          <div className="zz-outline-form">
            <WritingProfileFields
              value={{ ...writing, ...profilePatch }}
              onChange={setProfilePatch}
            />
            {chapters.length > 0 ? (
              <div className="zz-field">
                <span className="zz-field__label">{C.outlineBoard.publishedThroughLabel}</span>
                <Select
                  label={C.outlineBoard.publishedThroughLabel}
                  testId="publish-field-through"
                  value={pubInput}
                  options={[
                    { value: "", label: C.outlineBoard.unpublishedOption },
                    ...(pubInput && !chapters.some((c) => c.id === pubInput)
                      ? [{ value: pubInput, label: pubInput }]
                      : []),
                    ...chapters.map((ch) => ({
                      value: ch.id,
                      label: `${C.outlineBoard.chapterTag(ch.position)} · ${ch.title || ch.id}`,
                    })),
                  ]}
                  onChange={setPubInput}
                />
                <span className="zz-field__hint">{C.outlineBoard.publishedThroughHint}</span>
              </div>
            ) : (
              <TextField
                label={C.outlineBoard.publishedThroughLabel}
                value={pubInput}
                onChange={setPubInput}
                hint={C.outlineBoard.publishedThroughHint}
                testId="publish-field-through"
              />
            )}
            <TextField
              label={C.outlineBoard.dailyTargetLabel}
              value={dailyInput}
              onChange={setDailyInput}
              testId="publish-field-daily"
            />
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

/** 大纲看板表格视图：展示全部已建章节序号、标题、字数与状态。 */
export function BoardChapterTable({
  chapters,
  onOpen,
}: {
  chapters: readonly ChapterRowView[];
  onOpen: (id: string) => void;
}) {
  if (!chapters.length) return <Empty title={C.fanqie.emptyBoard} />;
  return (
    <div className="zz-board__sheet">
      <table className="zz-table">
        <thead>
          <tr>
            <th className="zz-table__num">{C.fanqie.index}</th>
            <th>{C.fanqie.chapterTitle}</th>
            <th className="zz-table__num">{C.fanqie.words}</th>
            <th>{C.fanqie.status}</th>
          </tr>
        </thead>
        <tbody>
          {chapters.map((c, index) => (
            <tr key={c.id} data-testid="board-row" data-chapter-id={c.id} data-status={c.status}>
              <td className="zz-table__num zz-table__muted">
                {String(index + 1).padStart(2, "0")}
              </td>
              <td>
                <button type="button" className="zz-link" onClick={() => onOpen(c.id)}>
                  {c.title || c.id}
                </button>
              </td>
              <td className="zz-table__num">{c.wordCount.toLocaleString("zh-CN")}</td>
              <td>
                <StatusChip
                  tone={statusChipTone("fanqie", c.status)}
                  label={statusLabel("fanqie", c.status)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
