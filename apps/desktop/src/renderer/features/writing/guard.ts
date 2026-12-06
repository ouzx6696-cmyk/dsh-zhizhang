/** 编辑器离开守卫纯规则：保存中禁止离开，未保存修改需作者确认。 */
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";

const LEAVE_MESSAGE = W.editor.leave;

export interface EditorGuardSnapshot {
  dirty: boolean;
  saving: boolean;
  discard: () => void;
}

export type LeaveState = "clean" | "dirty" | "saving";

export function leaveState(
  current: Pick<EditorGuardSnapshot, "dirty" | "saving"> | null | undefined,
): LeaveState {
  return current?.saving ? "saving" : current?.dirty ? "dirty" : "clean";
}

export function canLeaveEdit(
  current: Pick<EditorGuardSnapshot, "dirty" | "saving"> | null | undefined,
  ask: (message: string) => Promise<boolean> | boolean,
  blocked: () => void = () => {},
): Promise<boolean> | boolean {
  if (current?.saving) {
    blocked();
    return false;
  }
  return !current?.dirty || ask(LEAVE_MESSAGE);
}
