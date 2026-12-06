/**
 * 主进程 → 渲染层推送事件（单一通道 "zhizhang:event"）。
 * 渲染端按 kind 分派：`switch (event.kind)`，末尾以 never 穷尽检查兜底。
 */
import type { SessionEvent } from "@zhizhang/agent";
import type { ErrorCode } from "@zhizhang/core/errors";
import type { CommandRefreshScope } from "@zhizhang/workbench/contract";
import type { Focus, RunningRow, Target, UpdateStatus, WorkspaceStatus } from "./views.js";

export type { SessionEvent };

/** 写作区数据变化的范围，渲染层据此决定刷新哪一块。 */
export type ChangeScope = CommandRefreshScope;

export type NoticeCode = ErrorCode | "settings.reset" | "workspace.taken_over" | "backup.done";

export type DesktopEvent =
  | { kind: "running"; rows: RunningRow[] }
  | { kind: "session"; target: Target; conversationId: string; event: SessionEvent }
  | { kind: "workspace.changed"; target: Target; revision: string; scope: ChangeScope }
  | { kind: "workspace.status"; status: WorkspaceStatus }
  | { kind: "navigate"; target: Target; focus?: Focus }
  | {
      kind: "assistant.patch";
      target: Target;
      patch: {
        chapterId?: string;
        articleId?: string;
        quote: string;
        replacement: string;
        rationale: string;
      };
    }
  | { kind: "updates"; status: UpdateStatus }
  | { kind: "notice"; code: NoticeCode; message?: string; data?: Record<string, unknown> };
