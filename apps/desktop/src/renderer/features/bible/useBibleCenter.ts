import { useCallback, useEffect, useState } from "react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type {
  AuditFinding,
  Bible,
  BibleOp,
  Entity,
  EntityTimelineResult,
  MemoryRollup,
  Thread,
} from "@zhizhang/fanqie/bible";
import type { LearningView, Target } from "../../../shared/views";
import { askConfirm } from "../../state/confirm";
import { dispatchSkill, modelReady, switchView } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { getCachedBible } from "../../state/resourceCache";
import { desktopStore, useDesktop } from "../../state/store";
import { errorText, notifyError, run } from "../../format";

const C = DESKTOP_COPY;
export type BibleTab =
  "entities" | "threads" | "knowledge" | "rollups" | "pending" | "learning" | "trace";

const VALID_TABS = new Set<string>([
  "entities",
  "threads",
  "knowledge",
  "rollups",
  "pending",
  "learning",
  "trace",
]);

function isBibleTab(raw: string): raw is BibleTab {
  return VALID_TABS.has(raw);
}

export function useBibleCenter(target: Target) {
  const work = target.path;
  const revision = useDesktop((s) => s.revisions.bible);
  const chapters = useDesktop((s) => s.chapters);
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const settings = useDesktop((s) => s.settings);
  const jumpBibleTab = useDesktop((s) => s.jumpBibleTab);

  const [tab, setTab] = useState<BibleTab>(() =>
    isBibleTab(jumpBibleTab) ? jumpBibleTab : "entities",
  );
  const [bible, setBible] = useState<Bible | null>(null);
  const [asOf, setAsOf] = useState(0);
  const [findings, setFindings] = useState<AuditFinding[] | null>(null);
  const [traceResult, setTraceResult] = useState<EntityTimelineResult | null>(null);
  const [learning, setLearning] = useState<LearningView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [editingEntity, setEditingEntity] = useState<{
    open: boolean;
    value: Entity | null;
  } | null>(null);

  useEffect(() => {
    if (isBibleTab(jumpBibleTab)) {
      setTab(jumpBibleTab);
      desktopStore.set({ jumpBibleTab: "" });
    }
  }, [jumpBibleTab]);

  const maxChapter = Math.max(chapters.length, bible?.chapters.length ?? 0);
  const bibleGuard = useRequestGuard(work);
  const learningGuard = useRequestGuard(work);

  const load = useCallback(
    async (force = false) => {
      const isCurrent = bibleGuard();
      try {
        const nextBible = await getCachedBible(work, force);
        if (!isCurrent()) return;
        setBible(nextBible);
        setError("");
      } catch (err) {
        if (isCurrent()) setError(errorText(err));
      }
    },
    [work, bibleGuard],
  );

  useEffect(() => {
    void load();
  }, [load, revision]);

  useEffect(() => {
    if (tab !== "learning") return;
    const isCurrent = learningGuard();
    desktop
      .learning(target)
      .then((next) => {
        if (isCurrent()) setLearning(next);
      })
      .catch(() => {
        if (isCurrent()) setLearning(null);
      });
  }, [tab, target, revision, learningGuard]);

  const withBusy = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const decide = async (id: string, decision: "accept" | "reject") => {
    const item = bible?.pending.find((p) => p.id === id);
    let overrideConflict = false;
    if (decision === "accept" && item?.conflictsWith) {
      const ok = await askConfirm({
        message: C.bible.conflictOverrideConfirm(item.conflictsWith),
        confirmLabel: C.bible.accept,
        danger: true,
      });
      if (!ok) return;
      overrideConflict = true;
    }
    await withBusy(id, async () => {
      try {
        await desktop.workbench("fanqie.bible.decide", {
          work,
          id,
          decision,
          ...(overrideConflict ? { overrideConflict: true } : {}),
        });
      } finally {
        await load(false);
      }
    });
  };

  const acceptAllLocated = () => {
    const targets =
      bible?.pending.filter((item) => item.located !== false && !item.conflictsWith) ?? [];
    if (!targets.length) return;
    return withBusy("accept-all", async () => {
      const res = await desktop.workbench("fanqie.bible.decideMany", {
        work,
        ids: targets.map((item) => item.id),
        decision: "accept",
      });
      await load(false);
      if (res.skipped.length > 0) {
        notify({
          tone: "warning",
          text: C.bible.acceptAllPartial(res.applied, res.skipped.length),
        });
      } else {
        notify({ tone: "success", text: C.bible.acceptAllDone(res.applied) });
      }
    });
  };

  const runAudit = () =>
    withBusy("audit", async () => {
      const res = await desktop.workbench("fanqie.bible.audit", {
        work,
        upTo: Math.max(1, maxChapter),
      });
      setFindings(res.findings);
    });

  const runTrace = (traceQuery: string, includeBody: boolean) =>
    withBusy("trace", async () => {
      setTraceResult(
        await desktop.workbench("fanqie.bible.trace", { work, query: traceQuery, includeBody }),
      );
    });

  const jumpChapter = (chapterIndex: number, chapterId?: string) => {
    const ch = chapterId ? chapters.find((c) => c.id === chapterId) : chapters[chapterIndex - 1];
    run(() => switchView("writing", ch ? { jumpChapterId: ch.id } : undefined));
  };

  const askAssistantAudit = async () => {
    await dispatchSkill(C.bibleCenter.askAssistantAudit, "book-health").catch(notifyError);
  };

  const askSyncHotState = async () => {
    await dispatchSkill(C.bibleCenter.hotStateSyncPrompt, "extract-ledger").catch(notifyError);
  };

  const askSettleHotState = () => {
    void dispatchSkill(C.bibleCenter.hotStateSettlePrompt, "extract-ledger").catch(notifyError);
  };

  const updateLocks = (entityId: string, locked: string[]) =>
    withBusy(`lock-${entityId}`, async () => {
      await desktop.workbench("fanqie.bible.updateEntityLocks", { work, entityId, locked });
      notify({ tone: "success", text: C.memoryCenter.lockSaved });
      await load(false);
    });

  const upsertRollup = (rollup: Omit<MemoryRollup, "provenance">) =>
    withBusy("rollup", async () => {
      await desktop.workbench("fanqie.bible.upsertRollup", { work, rollup });
      notify({ tone: "success", text: C.memoryCenter.rollupSaved });
      await load(false);
    });

  const commitAuthorOp = (busyKey: string, op: BibleOp, successText: string) =>
    withBusy(busyKey, async () => {
      const { items } = await desktop.workbench("fanqie.bible.propose", {
        work,
        ops: [op],
        from: { source: "author", at: new Date().toISOString() },
      });
      if (items[0]) {
        await desktop.workbench("fanqie.bible.decide", {
          work,
          id: items[0].id,
          decision: "accept",
          overrideConflict: true,
        });
      }
      notify({ tone: "success", text: successText });
      await load(false);
    });

  const saveEntity = async (entity: Entity) => {
    await commitAuthorOp(
      `entity-${entity.id}`,
      { type: "entity.upsert", entity },
      C.bibleCenter.entitySaved,
    );
    setEditingEntity(null);
  };

  const saveThread = async (thread: Thread) => {
    await commitAuthorOp(
      `thread-${thread.id}`,
      { type: "thread.upsert", thread },
      C.bibleCenter.threadSaved,
    );
  };

  return {
    tab,
    setTab,
    bible,
    asOf,
    setAsOf,
    findings,
    traceResult,
    learning,
    error,
    busy,
    editingEntity,
    setEditingEntity,
    readonly,
    chaptersCount: chapters.length,
    canSync: !readonly && modelReady(settings),
    maxChapter,
    decide,
    acceptAllLocated,
    runAudit,
    runTrace,
    jumpChapter,
    askAssistantAudit,
    askSyncHotState,
    askSettleHotState,
    updateLocks,
    upsertRollup,
    saveEntity,
    saveThread,
  };
}
