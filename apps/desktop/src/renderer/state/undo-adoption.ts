import { desktop } from "./desktop";
import { requireSavedEditor } from "./editor-policy";
import { desktopStore, sameTarget, type AdoptedUndo } from "./store";

const pending = new WeakSet<AdoptedUndo>();

export async function undoAdoption(snapshot: AdoptedUndo): Promise<boolean> {
  if (
    desktopStore.get().adoptedUndo !== snapshot ||
    pending.has(snapshot) ||
    !snapshot.afterRevision
  )
    return false;
  const { selected, focus } = desktopStore.get();
  if (
    selected &&
    (!sameTarget(selected.target, snapshot.target) ||
      (snapshot.target.mode === "fanqie" && focus.chapter !== snapshot.chapter))
  )
    return false;
  if (!requireSavedEditor()) return false;
  pending.add(snapshot);
  try {
    const { target, chapter, title, body, afterRevision } = snapshot;
    if (target.mode === "toutiao") {
      await desktop.workbench("toutiao.draft.save", {
        articleDir: target.path,
        title,
        body,
        revision: afterRevision,
      });
    } else {
      await desktop.workbench("fanqie.chapter.save", {
        work: target.path,
        chapter,
        title: title || undefined,
        body,
        base: afterRevision,
        allowEmpty: true,
      });
    }
    if (desktopStore.get().adoptedUndo === snapshot) {
      const scope = target.mode === "toutiao" ? "draft" : "chapter";
      desktopStore.set((s) => ({
        adoptedUndo: null,
        revisions: { ...s.revisions, [scope]: s.revisions[scope] + 1 },
      }));
    }
    return true;
  } finally {
    pending.delete(snapshot);
  }
}
