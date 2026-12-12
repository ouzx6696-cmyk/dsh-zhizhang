import { desktop } from "./desktop";
import { desktopStore, type AdoptedUndo } from "./store";

const pending = new WeakSet<AdoptedUndo>();

export async function undoAdoption(snapshot: AdoptedUndo): Promise<boolean> {
  if (
    desktopStore.get().adoptedUndo !== snapshot ||
    pending.has(snapshot) ||
    !snapshot.afterRevision
  )
    return false;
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
    if (desktopStore.get().adoptedUndo === snapshot) desktopStore.set({ adoptedUndo: null });
    return true;
  } finally {
    pending.delete(snapshot);
  }
}
