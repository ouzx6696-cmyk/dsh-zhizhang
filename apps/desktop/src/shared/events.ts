/**
 * 主进程 → 渲染层推送事件（单一通道 "zhizhang:event"）。
 * 渲染端按 kind 分派：`switch (event.kind)`，末尾以 never 穷尽检查兜底。
 */
import type { SessionEvent } from "@zhizhang/agent";
import type { ErrorCode } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";
import type { CommandRefreshScope } from "./contract/index.js";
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

const CHANGE_SCOPES: ReadonlySet<string> = new Set<ChangeScope>([
  "rows",
  "chapter",
  "bible",
  "article",
  "draft",
  "skills",
  "library",
]);

function isTarget(value: unknown): value is Target {
  return (
    isRecord(value) &&
    (value.mode === "fanqie" || value.mode === "toutiao") &&
    typeof value.path === "string" &&
    (value.subId === undefined || typeof value.subId === "string")
  );
}

/** 运行时校验 WorkspaceStatus（供浏览器 SSE 断线重连同步使用，零 as 断言）。 */
export function isWorkspaceStatus(value: unknown): value is WorkspaceStatus {
  if (!isRecord(value)) return false;
  if (
    typeof value.root !== "string" ||
    typeof value.configured !== "boolean" ||
    typeof value.readonly !== "boolean"
  ) {
    return false;
  }
  if (value.owner !== undefined && typeof value.owner !== "string") return false;
  if (!isRecord(value.roots)) return false;
  return (
    typeof value.roots.fanqie === "string" &&
    typeof value.roots.toutiao === "string" &&
    typeof value.roots.library === "string"
  );
}

/** 运行时校验 SSE 推送的 DesktopEvent 帧（零 as 断言，忽略畸形帧）。 */
export function isDesktopEvent(value: unknown): value is DesktopEvent {
  if (!isRecord(value) || typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "running":
      return Array.isArray(value.rows);
    case "session":
      return (
        isTarget(value.target) &&
        typeof value.conversationId === "string" &&
        isRecord(value.event) &&
        typeof value.event.type === "string"
      );
    case "workspace.changed":
      return (
        isTarget(value.target) &&
        typeof value.revision === "string" &&
        typeof value.scope === "string" &&
        CHANGE_SCOPES.has(value.scope)
      );
    case "workspace.status":
      return isWorkspaceStatus(value.status);
    case "navigate":
      return isTarget(value.target) && (value.focus === undefined || isRecord(value.focus));
    case "assistant.patch":
      return (
        isTarget(value.target) &&
        isRecord(value.patch) &&
        typeof value.patch.quote === "string" &&
        typeof value.patch.replacement === "string" &&
        typeof value.patch.rationale === "string"
      );
    case "updates":
      return (
        isRecord(value.status) &&
        typeof value.status.state === "string" &&
        typeof value.status.version === "string"
      );
    case "notice":
      return typeof value.code === "string";
    default:
      return false;
  }
}
