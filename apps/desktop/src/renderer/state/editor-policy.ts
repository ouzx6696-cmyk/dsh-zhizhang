/** 切换文稿可以明确放弃修改；导出、回滚等只接受已保存版本，绝不代为放弃。 */
import { DESKTOP_COPY as C, WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { canLeaveEdit, isEditorPending, type EditorGuardSnapshot } from "../features/writing/guard";
import { askConfirm } from "./confirm";
import { desktopStore } from "./store";

let editor: EditorGuardSnapshot | null = null;

function sameEditorSnapshot(a: EditorGuardSnapshot | null, b: EditorGuardSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.version !== undefined && b.version !== undefined && a.version === b.version;
}

export function trackEditor(snapshot: EditorGuardSnapshot | null): void {
  editor = snapshot;
  const dirty = isEditorPending(snapshot);
  const focus = desktopStore.get().focus;
  if (Boolean(focus.dirty) !== dirty) desktopStore.set({ focus: { ...focus, dirty } });
}

export function hasUnsavedChanges(): boolean {
  return isEditorPending(editor);
}

export function requireSavedEditor(): boolean {
  if (!isEditorPending(editor) && !desktopStore.get().focus.dirty) return true;
  notify({
    tone: "warning",
    text: editor?.recovering
      ? W.editor.recoveryBlocked
      : editor?.saving
        ? C.shell.savingBlocked
        : W.editor.savedRequired,
  });
  return false;
}

// 先授权，待目标可用再放弃；失败或等待期间出现新输入时，原稿必须保留。
export async function prepareLeave(): Promise<(() => boolean) | null> {
  const before = editor;
  if (before?.recovering) {
    requireSavedEditor();
    return null;
  }
  const ok = await canLeaveEdit(
    before,
    (message) => askConfirm(message),
    () => notify({ tone: "warning", text: C.shell.savingBlocked }),
  );
  if (!ok || !sameEditorSnapshot(before, editor)) return null;
  return () => {
    if (!sameEditorSnapshot(before, editor)) {
      notify({ tone: "warning", text: W.editor.changed });
      return false;
    }
    if (before?.dirty) {
      trackEditor(null);
      before.discard();
    }
    return true;
  };
}

export async function canLeave(): Promise<boolean> {
  const commit = await prepareLeave();
  return commit?.() ?? false;
}
