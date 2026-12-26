import React, { useMemo, useState } from "react";
import { ArrowUpRight, CheckCircle2, Edit3, Plus, RotateCcw } from "lucide-react";
import { COPY, DESKTOP_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog, Empty, Segmented } from "@zhizhang/ui/primitives";
import type { Thread } from "@zhizhang/fanqie/bible";
import { findOverdueForeshadowing } from "@zhizhang/fanqie/studio";

const C = DESKTOP_COPY;
type ThreadFilter = "all" | "open" | "overdue" | "closed";
const THREAD_KINDS: readonly Thread["kind"][] = ["foreshadow", "mystery", "promise", "debt"];

function isThreadKind(value: string): value is Thread["kind"] {
  return THREAD_KINDS.some((k) => k === value);
}

function ThreadDialog({
  initial,
  busy,
  onClose,
  onSave,
}: {
  initial: Thread | null;
  busy: boolean;
  onClose: () => void;
  onSave: (thread: Thread) => Promise<void>;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [kind, setKind] = useState<Thread["kind"]>(initial?.kind ?? "foreshadow");
  const [opened, setOpened] = useState(String(initial?.opened ?? 1));
  const [planned, setPlanned] = useState(
    initial?.plannedPayoff !== undefined ? String(initial.plannedPayoff) : "",
  );
  const [note, setNote] = useState(initial?.beats.at(-1)?.note ?? "");

  const submit = () => {
    if (!title.trim()) return;
    const openNum = Math.max(1, Number.parseInt(opened, 10) || 1);
    const planNum = Number.parseInt(planned, 10);
    const trimmedNote = note.trim();
    const beats = initial?.beats?.length
      ? initial.beats
      : trimmedNote
        ? [{ chapter: openNum, kind: "plant" as const, note: trimmedNote }]
        : [];
    const nextBeats =
      initial && trimmedNote && trimmedNote !== initial.beats.at(-1)?.note
        ? [...beats, { chapter: openNum, kind: "push" as const, note: trimmedNote }]
        : beats;
    const thread: Thread = {
      id: initial?.id ?? `th-${Date.now().toString(36)}`,
      title: title.trim(),
      kind,
      opened: openNum,
      ...(initial?.basis ? { basis: initial.basis } : {}),
      ...(initial?.sourceRevision ? { sourceRevision: initial.sourceRevision } : {}),
      ...(initial?.validFrom !== undefined ? { validFrom: initial.validFrom } : {}),
      ...(initial?.validUntil !== undefined ? { validUntil: initial.validUntil } : {}),
      ...(initial?.confirmation ? { confirmation: initial.confirmation } : {}),
      ...(initial?.closedAt !== undefined ? { closedAt: initial.closedAt } : {}),
      ...(Number.isFinite(planNum) && planNum >= openNum ? { plannedPayoff: planNum } : {}),
      beats: nextBeats,
      status: initial?.status ?? "open",
    };
    void onSave(thread);
  };

  return (
    <Dialog
      title={initial ? C.bibleCenter.editThread : C.bibleCenter.addThread}
      closeLabel={COPY.close}
      size="sm"
      testId="bible-thread-dialog"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{COPY.cancel}</Button>
          <Button
            variant="primary"
            data-testid="bible-thread-save"
            loading={busy}
            disabled={!title.trim()}
            onClick={submit}
          >
            {C.bibleCenter.saveThread}
          </Button>
        </>
      }
    >
      <div className="zz-outline-form">
        <label className="zz-brief-field">
          <span>{C.bibleCenter.threadTitle}</span>
          <input
            type="text"
            className="zz-input"
            data-testid="thread-form-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            autoFocus
          />
        </label>
        <div className="zz-outline-form__row">
          <label className="zz-brief-field">
            <span>{C.bibleCenter.threadKind}</span>
            <select
              className="zz-input"
              value={kind}
              onChange={(e) => {
                if (isThreadKind(e.target.value)) setKind(e.target.value);
              }}
            >
              {THREAD_KINDS.map((k) => (
                <option key={k} value={k}>
                  {C.bibleCenter.threadKindLabel(k)}
                </option>
              ))}
            </select>
          </label>
          <label className="zz-brief-field">
            <span>{C.bibleCenter.threadOpened}</span>
            <input
              type="number"
              min={1}
              className="zz-input"
              value={opened}
              onChange={(e) => setOpened(e.target.value)}
            />
          </label>
        </div>
        <label className="zz-brief-field">
          <span>{C.bibleCenter.threadPlannedPayoff}</span>
          <input
            type="number"
            min={1}
            className="zz-input"
            value={planned}
            onChange={(e) => setPlanned(e.target.value)}
          />
        </label>
        <label className="zz-brief-field">
          <span>{C.bibleCenter.threadNote}</span>
          <textarea
            className="zz-textarea"
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>
    </Dialog>
  );
}

export function BibleThreadsTab({
  threads,
  chaptersCount,
  maxChapter,
  readonly,
  busy,
  onSaveThread,
  onJumpChapter,
}: {
  threads: readonly Thread[];
  chaptersCount: number;
  maxChapter: number;
  readonly: boolean;
  busy: string;
  onSaveThread: (thread: Thread) => Promise<void>;
  onJumpChapter: (chapterIndex: number) => void;
}) {
  const [filter, setFilter] = useState<ThreadFilter>("all");
  const [editing, setEditing] = useState<{ open: boolean; value: Thread | null } | null>(null);

  const overdueMap = useMemo(() => {
    const map = new Map<string, number>();
    if (maxChapter <= 0) return map;
    for (const item of findOverdueForeshadowing(threads, maxChapter + 1)) {
      map.set(item.threadId, Math.max(1, item.overdueBy));
    }
    return map;
  }, [threads, maxChapter]);

  const visible = useMemo(() => {
    const filtered = threads.filter((t) => {
      if (filter === "open") return t.status === "open";
      if (filter === "overdue") return overdueMap.has(t.id);
      if (filter === "closed") return t.status !== "open";
      return true;
    });
    return [...filtered].sort((a, b) => {
      const aOver = overdueMap.get(a.id) ?? 0;
      const bOver = overdueMap.get(b.id) ?? 0;
      if (aOver !== bOver) return bOver - aOver;
      return a.opened - b.opened;
    });
  }, [threads, filter, overdueMap]);

  const toggleStatus = (thread: Thread) => {
    const nextStatus: Thread["status"] = thread.status === "open" ? "paid" : "open";
    const endChapter = Math.max(thread.opened, maxChapter || 1);
    const nextBeats =
      nextStatus === "paid" && !thread.beats.some((b) => b.kind === "pay")
        ? [...thread.beats, { chapter: endChapter, kind: "pay" as const, note: thread.title }]
        : thread.beats;
    void onSaveThread({
      ...thread,
      status: nextStatus,
      beats: nextBeats,
    });
  };

  return (
    <div className="zz-bible-center__body">
      <div className="zz-bible-toolbar">
        <Segmented<ThreadFilter>
          size="sm"
          label={C.bibleCenter.tabThreads}
          value={filter}
          options={[
            { value: "all", label: C.bibleCenter.threadFilterAll },
            { value: "open", label: C.bibleCenter.threadOpen },
            {
              value: "overdue",
              label:
                overdueMap.size > 0
                  ? `${C.bibleCenter.threadFilterOverdue} (${overdueMap.size})`
                  : C.bibleCenter.threadFilterOverdue,
            },
            { value: "closed", label: C.bibleCenter.threadClosed },
          ]}
          onChange={setFilter}
        />
        {!readonly ? (
          <Button
            size="sm"
            variant="soft"
            data-testid="bible-add-thread"
            onClick={() => setEditing({ open: true, value: null })}
          >
            <Plus size={13} aria-hidden="true" />
            {C.bibleCenter.addThread}
          </Button>
        ) : null}
      </div>

      {visible.length ? (
        <div className="zz-card-grid">
          {visible.map((thread) => {
            const latestNote = thread.beats.at(-1)?.note;
            const overdueBy = overdueMap.get(thread.id) ?? 0;
            return (
              <article
                key={thread.id}
                className="zz-entity-card"
                data-status={thread.status}
                data-overdue={overdueBy > 0 ? "true" : undefined}
              >
                <header className="zz-entity-card__head">
                  <strong>{thread.title}</strong>
                  <div className="zz-row">
                    {overdueBy > 0 ? (
                      <span
                        className="zz-track-pill zz-track-pill--warn zz-tabular"
                        data-testid={`thread-overdue-${thread.id}`}
                      >
                        {C.bibleCenter.threadOverdueBadge(overdueBy)}
                      </span>
                    ) : null}
                    <span className="zz-meta-tag">
                      {C.bibleCenter.threadKindLabel(thread.kind)}
                    </span>
                    <span className="zz-meta-tag">
                      {thread.status === "open"
                        ? C.bibleCenter.threadOpen
                        : C.bibleCenter.threadClosed}
                    </span>
                  </div>
                </header>
                <p className="zz-muted zz-tabular">
                  {C.bibleCenter.threadOpenedAt(thread.opened)}
                  {thread.plannedPayoff
                    ? ` · ${C.bibleCenter.threadPlanned(thread.plannedPayoff)}`
                    : ""}
                </p>
                {latestNote && latestNote !== thread.title ? <p>{latestNote}</p> : null}
                <div className="zz-row">
                  {chaptersCount >= thread.opened ? (
                    <Button size="xs" variant="ghost" onClick={() => onJumpChapter(thread.opened)}>
                      {C.bibleCenter.jumpChapter}
                      <ArrowUpRight size={12} aria-hidden="true" />
                    </Button>
                  ) : null}
                  {!readonly ? (
                    <>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy === `thread-${thread.id}`}
                        onClick={() => setEditing({ open: true, value: thread })}
                      >
                        <Edit3 size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        size="xs"
                        variant="soft"
                        data-testid={`thread-toggle-${thread.id}`}
                        loading={busy === `thread-${thread.id}`}
                        onClick={() => toggleStatus(thread)}
                      >
                        {thread.status === "open" ? (
                          <CheckCircle2 size={12} aria-hidden="true" />
                        ) : (
                          <RotateCcw size={12} aria-hidden="true" />
                        )}
                        {thread.status === "open"
                          ? C.bibleCenter.threadMarkPaid
                          : C.bibleCenter.threadReopen}
                      </Button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Empty title={C.bibleCenter.emptyThreads} />
      )}

      {editing?.open ? (
        <ThreadDialog
          initial={editing.value}
          busy={busy.startsWith("thread-")}
          onClose={() => setEditing(null)}
          onSave={async (thread) => {
            await onSaveThread(thread);
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}
