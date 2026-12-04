import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Empty, StatusChip } from "@zhizhang/ui/primitives";
import { statusChipTone, statusLabel } from "@zhizhang/ui/status";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { BookVolume, ChapterOutlineItem, WorkPlanView } from "@zhizhang/fanqie";
import type { ChapterRowView } from "@zhizhang/fanqie/view";
import type { Target } from "../../../shared/views";
import { chatStore } from "../../state/chatStore";
import { modelReady, openDock, sendMessage } from "../../state/controller";
import { askConfirm } from "../../state/confirm";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError } from "../../format";
import { OutlineEditDialog, type OutlineEditTarget } from "./OutlineEditDialog";
import { OutlineTreeView, outlinesForAct } from "./OutlineTreeView";

const C = DESKTOP_COPY;
type BoardMode = "tree" | "table";

export function OutlineBoard({
  target,
  chapters,
  readonly,
  onOpen,
  onRefreshChapters,
}: {
  target: Target;
  chapters: readonly ChapterRowView[];
  readonly: boolean;
  onOpen: (id: string) => void;
  onRefreshChapters: () => void;
}) {
  const rowsRev = useDesktop((s) => s.revisions.rows);
  const [mode, setMode] = useState<BoardMode>("tree");
  const [plan, setPlan] = useState<WorkPlanView>({ volumes: [], outlines: [] });
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<OutlineEditTarget | null>(null);
  const [busy, setBusy] = useState("");
  const planGuard = useRequestGuard(target.path);

  const loadPlan = useCallback(async () => {
    const isCurrent = planGuard();
    try {
      const next = await desktop.workbench("fanqie.plan.get", { work: target.path });
      if (isCurrent()) setPlan(next);
    } catch {
      if (isCurrent()) setPlan({ volumes: [], outlines: [] });
    }
  }, [target.path, planGuard]);

  useEffect(() => {
    void loadPlan();
  }, [loadPlan, rowsRev]);

  const chapterByPos = useMemo(() => {
    const map = new Map<number, ChapterRowView>();
    for (const ch of chapters) map.set(ch.position, ch);
    return map;
  }, [chapters]);

  const actsTotal = useMemo(
    () => plan.volumes.reduce((sum, v) => sum + v.acts.length, 0),
    [plan.volumes],
  );
  const words = chapters.reduce((sum, c) => sum + c.wordCount, 0);
  const finals = chapters.filter((c) => c.status === "final").length;

  const assignedPositions = useMemo(() => {
    const set = new Set<number>();
    for (const vol of plan.volumes) {
      for (const act of vol.acts) {
        for (const item of outlinesForAct(plan.outlines, vol.volume, act)) {
          set.add(item.position);
        }
      }
    }
    return set;
  }, [plan]);

  const unassignedOutlines = useMemo(
    () => plan.outlines.filter((o) => !assignedPositions.has(o.position)),
    [plan.outlines, assignedPositions],
  );

  const persistPlan = async (patch: {
    volumes?: BookVolume[];
    outlines?: ChapterOutlineItem[];
  }) => {
    setBusy("save");
    try {
      const updated = await desktop.workbench("fanqie.plan.save", { work: target.path, ...patch });
      setPlan(updated);
      setEditing(null);
      notify({ tone: "success", text: C.outlineBoard.planSaved });
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const createFromOutline = async (position: number) => {
    setBusy(`create-${position}`);
    try {
      const res = await desktop.workbench("fanqie.chapter.createFromOutline", {
        work: target.path,
        position,
      });
      notify({ tone: "success", text: C.outlineBoard.chapterCreated(position) });
      await Promise.resolve(onRefreshChapters());
      onOpen(res.id);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const dispatchActPrompt = async (
    busyKey: string,
    prompt: string,
    skill: string,
    doneText: string,
  ) => {
    if (!modelReady(desktopStore.get().settings)) {
      notify({ tone: "warning", text: C.agent.noModel });
      return;
    }
    if (chatStore.get().busy) {
      notify({ tone: "info", text: C.agent.busyGuard });
      return;
    }
    setBusy(busyKey);
    try {
      openDock();
      await sendMessage(prompt, skill);
      notify({ tone: "success", text: doneText });
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const rollActOutline = (volume: number, actId?: string) =>
    dispatchActPrompt(
      `roll-${actId ?? volume}`,
      `请使用 /plan-outline 为第 ${volume} 卷${actId ? `（幕 ${actId}）` : ""} 滚动生成接下来 5 章章纲草案。`,
      "plan-outline",
      C.outlineBoard.rollStarted,
    );

  const acceptAct = (volume: number, act: WorkPlanView["volumes"][number]["acts"][number]) =>
    dispatchActPrompt(
      `accept-${act.id}`,
      C.outlineBoard.actAcceptPrompt(volume, act.id, act.title, act.startChapter, act.endChapter),
      "review-chapter",
      C.outlineBoard.actAcceptStarted,
    );

  const nextVolumeNum = (plan.volumes.at(-1)?.volume ?? 0) + 1;
  const nextOutlinePos =
    Math.max(
      plan.outlines.at(-1)?.position ?? 0,
      chapters.reduce((m, c) => Math.max(m, c.position), 0),
    ) + 1;

  const stats = [
    { id: "board-volumes", label: C.outlineBoard.statVolumes, val: plan.volumes.length },
    { id: "board-acts", label: C.outlineBoard.statActs, val: actsTotal },
    { id: "board-outlines", label: C.outlineBoard.statOutlines, val: plan.outlines.length },
    { id: "board-chapters", label: C.fanqie.statChapters, val: chapters.length },
    { id: "board-final", label: C.fanqie.statFinal, val: finals },
    { id: "board-words", label: C.fanqie.statWords, val: words.toLocaleString("zh-CN") },
  ];

  return (
    <section className="zz-board" data-testid="board" aria-label={C.topbar.viewBoard}>
      <header className="zz-board__stats">
        {stats.map((s) => (
          <div key={s.id} className="zz-board__stat" data-testid={s.id}>
            <span>{s.label}</span>
            <strong className="zz-tabular">{s.val}</strong>
          </div>
        ))}
      </header>

      <div className="zz-board__toolbar">
        <div className="zz-seg" role="tablist" aria-label={C.topbar.viewBoard}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "tree"}
            data-testid="board-mode-tree"
            className="zz-seg__btn"
            onClick={() => setMode("tree")}
          >
            {C.outlineBoard.modeTree}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "table"}
            data-testid="board-mode-table"
            className="zz-seg__btn"
            onClick={() => setMode("table")}
          >
            {C.outlineBoard.modeTable}
          </button>
        </div>
        {mode === "tree" ? (
          <div className="zz-row">
            <Button
              size="sm"
              disabled={readonly}
              data-testid="outline-add-volume"
              onClick={() =>
                setEditing({
                  kind: "volume",
                  isNew: true,
                  value: {
                    volume: nextVolumeNum,
                    title: "",
                    summary: "",
                    startChapter: nextOutlinePos,
                    endChapter: nextOutlinePos + 29,
                    acts: [],
                  },
                })
              }
            >
              <Plus size={13} aria-hidden="true" />
              {C.outlineBoard.addVolume}
            </Button>
            <Button
              size="sm"
              disabled={readonly}
              data-testid="outline-add-chapter"
              onClick={() =>
                setEditing({
                  kind: "chapter",
                  isNew: true,
                  value: {
                    position: nextOutlinePos,
                    volume: plan.volumes.at(-1)?.volume ?? 1,
                    title: "",
                    synopsis: "",
                    conflict: "",
                    hook: "",
                  },
                })
              }
            >
              <Plus size={13} aria-hidden="true" />
              {C.outlineBoard.addChapterOutline}
            </Button>
          </div>
        ) : null}
      </div>

      {mode === "table" ? (
        chapters.length ? (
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
                  <tr
                    key={c.id}
                    data-testid="board-row"
                    data-chapter-id={c.id}
                    data-status={c.status}
                  >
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
        ) : (
          <Empty title={C.fanqie.emptyBoard} />
        )
      ) : plan.volumes.length === 0 && plan.outlines.length === 0 ? (
        <Empty title={C.outlineBoard.emptyPlan} description={C.outlineBoard.emptyPlanHint} />
      ) : (
        <OutlineTreeView
          volumes={plan.volumes}
          outlines={plan.outlines}
          unassignedOutlines={unassignedOutlines}
          chapters={chapters}
          chapterByPos={chapterByPos}
          collapsed={collapsed}
          readonly={readonly}
          busy={busy}
          onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
          onEdit={setEditing}
          onOpenChapter={onOpen}
          onCreateFromOutline={(pos) => void createFromOutline(pos)}
          onRollAct={(vol, actId) => void rollActOutline(vol, actId)}
          onAcceptAct={(vol, act) => void acceptAct(vol, act)}
          onReorderOutlines={(nextOutlines) => void persistPlan({ outlines: nextOutlines })}
        />
      )}

      {editing ? (
        <OutlineEditDialog
          target={editing}
          busy={busy === "save"}
          onClose={() => setEditing(null)}
          onSaveVolume={(nextVol) => {
            const orig = editing.kind === "volume" ? editing.value.volume : undefined;
            if (orig !== nextVol.volume && plan.volumes.some((v) => v.volume === nextVol.volume)) {
              notify({ tone: "warning", text: C.outlineBoard.positionConflict });
              return;
            }
            const next =
              orig !== undefined && plan.volumes.some((v) => v.volume === orig)
                ? plan.volumes.map((v) => (v.volume === orig ? nextVol : v))
                : [...plan.volumes, nextVol];
            void persistPlan({ volumes: next.sort((a, b) => a.volume - b.volume) });
          }}
          onSaveAct={(volumeNum, nextAct) => {
            const nextVolumes = plan.volumes.map((v) =>
              v.volume !== volumeNum
                ? v
                : {
                    ...v,
                    acts: v.acts.some((a) => a.id === nextAct.id)
                      ? v.acts.map((a) => (a.id === nextAct.id ? nextAct : a))
                      : [...v.acts, nextAct],
                  },
            );
            void persistPlan({ volumes: nextVolumes });
          }}
          onSaveChapter={(nextChapter) => {
            const orig = editing.kind === "chapter" ? editing.value.position : undefined;
            if (
              orig !== nextChapter.position &&
              plan.outlines.some((o) => o.position === nextChapter.position)
            ) {
              notify({ tone: "warning", text: C.outlineBoard.positionConflict });
              return;
            }
            const next =
              orig !== undefined && plan.outlines.some((o) => o.position === orig)
                ? plan.outlines.map((o) => (o.position === orig ? nextChapter : o))
                : [...plan.outlines, nextChapter];
            void persistPlan({ outlines: next.sort((a, b) => a.position - b.position) });
          }}
          onDelete={() => {
            if (editing.kind === "chapter") {
              void persistPlan({
                outlines: plan.outlines.filter((o) => o.position !== editing.value.position),
              });
              return;
            }
            void askConfirm(C.outlineBoard.deleteConfirm).then((ok) => {
              if (!ok) return;
              void persistPlan({
                volumes:
                  editing.kind === "volume"
                    ? plan.volumes.filter((v) => v.volume !== editing.value.volume)
                    : plan.volumes.map((v) =>
                        v.volume === editing.volume
                          ? { ...v, acts: v.acts.filter((a) => a.id !== editing.value.id) }
                          : v,
                      ),
              });
            });
          }}
        />
      ) : null}
    </section>
  );
}
