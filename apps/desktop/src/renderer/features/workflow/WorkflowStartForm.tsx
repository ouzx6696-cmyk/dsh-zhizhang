import React, { useEffect, useState } from "react";
import { Eye } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Select } from "@zhizhang/ui/primitives";
import type { RunSummary, Target } from "../../../shared/views";
import { desktop } from "../../state/desktop";
import { baseName, desktopStore, useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";
import { ContextPreviewDialog } from "./ContextPreviewDialog";
import { WorkflowBriefFields, type PrevCandidateOption } from "./WorkflowBriefFields";
import { kindLabel } from "./workflow-model";
import {
  buildBrief,
  buildWorkflowRequest,
  cleanChapterTitle,
  FANQIE_TOOL_KINDS,
  isFanqieStartKind,
  isWorkflowReady,
  REVISE_MODES,
  type ReviseMode,
  type StartKind,
} from "./workflow-request";

const C = DESKTOP_COPY;

export function WorkflowStartForm({
  target,
  onStarted,
}: {
  target: Target;
  onStarted: (run: RunSummary) => void;
}) {
  const chapters = useDesktop((s) => s.chapters);
  const preset = useDesktop((s) => s.pipelineChapter);
  const presetKind = useDesktop((s) => s.pipelineKind);
  const pendingBrief = useDesktop((s) => s.pendingBrief);
  const focusChapter = useDesktop((s) => s.focus.chapter ?? "");
  const workTitle = useDesktop((s) => s.selected?.label ?? "");
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const root = useDesktop((s) => s.workspace?.roots.toutiao ?? "");

  const [kind, setKind] = useState<StartKind>(
    target.mode === "toutiao" ? "toutiao.article" : "fanqie.chapter",
  );
  const [chapter, setChapter] = useState(preset || focusChapter || chapters[0]?.id || "");
  const [note, setNote] = useState("");
  const [reviseMode, setReviseMode] = useState<ReviseMode>("revise");
  const [continueFromExisting, setContinueFromExisting] = useState(false);
  const [continueAutoHint, setContinueAutoHint] = useState(false);
  const [golden, setGolden] = useState(false);
  const [multiAngle, setMultiAngle] = useState(false);
  const [briefGoal, setBriefGoal] = useState("");
  const [briefBeats, setBriefBeats] = useState("");
  const [briefKeep, setBriefKeep] = useState("");
  const [briefAvoid, setBriefAvoid] = useState("");
  const [briefOpen, setBriefOpen] = useState(false);
  const [previousCandidateId, setPreviousCandidateId] = useState("");
  const [prevCandidates, setPrevCandidates] = useState<PrevCandidateOption[]>([]);
  const [article, setArticle] = useState<{ genre: string; driver: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const chapterIndex = chapters.findIndex((c) => c.id === chapter);
  const currentChapter = chapterIndex >= 0 ? chapters[chapterIndex] : undefined;
  const prevChapterId = chapterIndex > 0 ? (chapters[chapterIndex - 1]?.id ?? "") : "";
  const isToolKind = FANQIE_TOOL_KINDS.includes(kind);
  const needsChapter =
    target.mode === "fanqie" && kind !== "fanqie.health" && kind !== "fanqie.book";

  useEffect(() => {
    if (preset) {
      setChapter(preset);
      desktopStore.set({ pipelineChapter: "" });
    }
  }, [preset]);

  useEffect(() => {
    if (!presetKind) return;
    if (target.mode === "fanqie" && isFanqieStartKind(presetKind)) {
      setKind(presetKind);
    } else if (target.mode === "toutiao" && presetKind === "toutiao.article") {
      setKind("toutiao.article");
    }
    desktopStore.set({ pipelineKind: "" });
  }, [presetKind, target.mode]);

  useEffect(() => {
    if (!pendingBrief || target.mode !== "fanqie") return;
    setKind("fanqie.chapter");
    if (pendingBrief.chapterId) setChapter(pendingBrief.chapterId);
    setBriefGoal(pendingBrief.goal ?? "");
    setBriefBeats(pendingBrief.beats ?? "");
    setBriefKeep(pendingBrief.keep ?? "");
    setBriefAvoid(pendingBrief.avoid ?? "");
    setBriefOpen(true);
    desktopStore.set({ pendingBrief: null });
  }, [pendingBrief, target.mode]);

  useEffect(() => {
    if (target.mode !== "fanqie") return;
    if (focusChapter && chapters.some((c) => c.id === focusChapter)) {
      setChapter(focusChapter);
      return;
    }
    setChapter((prev) => {
      if (prev && chapters.some((c) => c.id === prev)) return prev;
      return focusChapter || chapters[0]?.id || "";
    });
  }, [target.mode, focusChapter, chapters]);

  useEffect(() => {
    if (target.mode !== "fanqie" || kind !== "fanqie.chapter") {
      setContinueAutoHint(false);
      return;
    }
    const hasContent = (currentChapter?.wordCount ?? 0) > 0;
    setContinueFromExisting(hasContent);
    setContinueAutoHint(hasContent);
  }, [target.mode, kind, chapter, currentChapter?.wordCount]);

  useEffect(() => {
    setPreviousCandidateId("");
    if (target.mode !== "fanqie" || kind !== "fanqie.chapter" || !prevChapterId) {
      setPrevCandidates([]);
      return;
    }
    let alive = true;
    desktop
      .workbench("fanqie.candidate.list", { work: target.path, chapter: prevChapterId })
      .then(({ candidates }) => {
        if (!alive) return;
        const active = candidates
          .filter((c) => !c.accepted && !c.rejected)
          .map((c) => ({ id: c.id, title: c.title || c.id, wordCount: c.wordCount }));
        setPrevCandidates(active);
      })
      .catch(() => {
        if (alive) setPrevCandidates([]);
      });
    return () => {
      alive = false;
    };
  }, [target, kind, prevChapterId]);

  useEffect(() => {
    if (target.mode !== "toutiao" || !root) return;
    let alive = true;
    desktop
      .workbench("toutiao.articles", { root })
      .then(({ rows }) => {
        const row = rows.find((r) => r.id === baseName(target.path));
        if (alive && row) setArticle({ genre: row.genre, driver: row.driver });
      })
      .catch(notifyError);
    return () => {
      alive = false;
    };
  }, [target, root]);

  const filledBriefCount = [briefGoal, briefBeats, briefKeep, briefAvoid].filter(
    (v) => v.trim().length > 0,
  ).length;

  const ready = isWorkflowReady({
    readonly,
    kind,
    article,
    chaptersCount: chapters.length,
    note,
    chapter,
  });

  const start = async () => {
    setBusy(true);
    try {
      const payload = buildWorkflowRequest({
        kind,
        targetName: baseName(target.path),
        workTitle,
        chapter,
        chaptersCount: chapters.length,
        note,
        reviseMode,
        continueFromExisting,
        golden,
        multiAngle,
        previousCandidateId,
        briefGoal,
        briefBeats,
        briefKeep,
        briefAvoid,
        article,
      });
      const ref = await desktop.startRun(target, { kind, request: payload });
      const detail = await desktop.getRun(ref);
      if (detail) {
        onStarted({
          id: detail.id,
          kind: detail.kind,
          target,
          state: detail.state,
          stages: detail.steps.map((s) => s.id),
          usage: detail.usage,
          created: detail.created,
          updated: detail.updated,
        });
      }
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  const chapterOptions = chapters.map((c, index) => ({
    value: c.id,
    label: C.workflow.chapterRef(index + 1, cleanChapterTitle(c.title, c.id)),
  }));

  const showNoteField = kind !== "fanqie.health" && kind !== "fanqie.ledger";

  return (
    <form
      className="zz-stack"
      data-testid="workflow-start-form"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      {target.mode === "fanqie" ? (
        <>
          <div className="zz-kind-seg" role="group" aria-label={C.workflow.kindLabel}>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-write"
              aria-pressed={kind === "fanqie.chapter"}
              onClick={() => setKind("fanqie.chapter")}
            >
              {C.workflow.primaryWrite}
            </button>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-revise"
              aria-pressed={kind === "fanqie.revise"}
              onClick={() => setKind("fanqie.revise")}
            >
              {C.workflow.primaryRevise}
            </button>
            <button
              type="button"
              className="zz-kind-seg__btn"
              data-testid="workflow-seg-tools"
              aria-pressed={isToolKind}
              onClick={() => {
                if (!isToolKind) setKind("fanqie.review");
              }}
            >
              {C.workflow.primaryTools}
            </button>
          </div>
          {isToolKind ? (
            <Select<StartKind>
              label={C.workflow.moreToolsLabel}
              testId="workflow-kind"
              value={kind}
              options={FANQIE_TOOL_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))}
              onChange={setKind}
            />
          ) : null}
        </>
      ) : null}

      {needsChapter ? (
        chapterOptions.length ? (
          <Select
            label={C.workflow.chapter}
            testId="workflow-chapter"
            value={chapter}
            placeholder={C.workflow.pickChapter}
            options={chapterOptions}
            onChange={setChapter}
          />
        ) : (
          <TextField
            label={C.workflow.chapter}
            value={chapter}
            onChange={setChapter}
            testId="workflow-chapter"
            hint={C.fanqie.chapterIdHint}
          />
        )
      ) : null}

      {target.mode === "fanqie" && kind === "fanqie.revise" ? (
        <Select<ReviseMode>
          label={C.workflow.reviseModeLabel}
          testId="workflow-revise-mode"
          value={reviseMode}
          options={REVISE_MODES.map((m) => ({ value: m, label: C.workflow.reviseModes[m] }))}
          onChange={setReviseMode}
        />
      ) : null}

      {target.mode === "fanqie" && kind === "fanqie.chapter" ? (
        <WorkflowBriefFields
          continueFromExisting={continueFromExisting}
          continueAutoHint={continueAutoHint}
          golden={golden}
          briefOpen={briefOpen}
          briefGoal={briefGoal}
          briefBeats={briefBeats}
          briefKeep={briefKeep}
          briefAvoid={briefAvoid}
          filledBriefCount={filledBriefCount}
          prevChapterId={prevChapterId}
          prevCandidates={prevCandidates}
          previousCandidateId={previousCandidateId}
          onContinueChange={(checked) => {
            setContinueFromExisting(checked);
            setContinueAutoHint(false);
          }}
          onGoldenChange={setGolden}
          onBriefOpenChange={setBriefOpen}
          onBriefGoalChange={setBriefGoal}
          onBriefBeatsChange={setBriefBeats}
          onBriefKeepChange={setBriefKeep}
          onBriefAvoidChange={setBriefAvoid}
          onPreviousCandidateChange={setPreviousCandidateId}
        />
      ) : null}

      {target.mode === "toutiao" ? (
        <div className="zz-workflow__opts">
          <label className="zz-workflow__opt">
            <input
              type="checkbox"
              data-testid="workflow-toutiao-multi"
              checked={multiAngle}
              onChange={(event) => setMultiAngle(event.target.checked)}
            />
            <span>{C.workflow.toutiaoMultiAngle}</span>
          </label>
        </div>
      ) : null}

      {showNoteField ? (
        <TextField
          label={kind === "fanqie.book" ? C.create.premise : C.workflow.note}
          value={note}
          onChange={setNote}
          testId="workflow-note"
          multiline
          placeholder={
            kind === "fanqie.book" ? C.workflow.bookPremisePlaceholder : C.workflow.notePlaceholder
          }
        />
      ) : null}
      <div className="zz-workflow__actions">
        <Button
          type="submit"
          variant="strong"
          data-testid="workflow-start"
          loading={busy}
          disabled={!ready}
        >
          {C.workflow.start}
        </Button>
        {target.mode === "fanqie" && needsChapter && chapter.trim() ? (
          <Button
            type="button"
            variant="ghost"
            data-testid="workflow-context-preview"
            onClick={() => setPreviewOpen(true)}
          >
            <Eye size={14} aria-hidden="true" />
            {C.contextInspector.trigger}
          </Button>
        ) : null}
      </div>
      {previewOpen && target.mode === "fanqie" && chapter.trim() ? (
        <ContextPreviewDialog
          work={target.path}
          chapterId={chapter.trim()}
          note={note}
          continueFromExisting={continueFromExisting}
          previousCandidateId={previousCandidateId || undefined}
          brief={buildBrief({ briefGoal, briefBeats, briefKeep, briefAvoid })}
          onClose={() => setPreviewOpen(false)}
        />
      ) : null}
    </form>
  );
}
