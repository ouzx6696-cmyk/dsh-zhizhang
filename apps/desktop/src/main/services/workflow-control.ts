import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { emptyUsage, transition, type RunRecord } from "@zhizhang/core/pipeline";
import { isRecord } from "@zhizhang/core/schema";
import type {
  ToolHost,
  ToolHostBriefDraft,
  ToolHostPatchSuggestion,
  ToolHostRunView,
} from "@zhizhang/core/tool";
import type { ChangeScope, DesktopEvent } from "../../shared/events.js";
import type { RunDetail, Target, WorkflowRerunOptions } from "../../shared/views.js";
import type { RunStore } from "./runs.js";

const SCOPE_BY_KIND: Record<string, ChangeScope> = {
  "fanqie.book": "rows",
  "fanqie.outline": "rows",
  "fanqie.chapter": "chapter",
  "fanqie.review": "chapter",
  "fanqie.revise": "chapter",
  "fanqie.ledger": "bible",
  "fanqie.health": "bible",
  "library.dissect": "library",
  "toutiao.article": "article",
};

export function changeScopeOfKind(kind: string): ChangeScope {
  return SCOPE_BY_KIND[kind] ?? "rows";
}

export async function saveRunWithRetry(
  runs: RunStore,
  clock: Clock,
  detail: RunDetail,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await runs.save(detail);
      return;
    } catch (err) {
      if (attempt >= 2) throw err;
      await clock.sleep((attempt + 1) * 50);
    }
  }
}

export function createInitialRunRecord(
  id: string,
  kind: string,
  target: Target,
  request: unknown,
  now: string,
): RunRecord {
  return {
    format: FORMAT_VERSION,
    id,
    kind,
    target,
    request,
    state: "running",
    stateHistory: [{ to: "running", reason: "start", at: now }],
    steps: [],
    usage: emptyUsage(),
    created: now,
    updated: now,
  };
}

/** 从已有运行记录按指定阶段回溯切分步骤并生成一条新的待运行记录，保留前序已完成的步骤缓存。 */
export function buildRerunRecord(
  detail: RunDetail,
  opts: WorkflowRerunOptions,
  now: string,
  newRunId: string,
): RunRecord {
  if (detail.state === "running") {
    throw new AppError("run.invalid_transition", "运行仍在进行中，请先暂停或等待结束", {
      state: detail.state,
    });
  }
  const fromStage = opts.fromStageId.trim();
  const cutIdx = detail.steps.findIndex(
    (s) => s.id === fromStage || s.id.startsWith(`${fromStage}-`),
  );
  if (cutIdx === -1) {
    throw new AppError("input.invalid", `未在运行记录中找到阶段：${fromStage}`, {
      field: "fromStageId",
    });
  }

  const steering = opts.steeringNote?.trim();
  let nextRequest: unknown = detail.request;
  if (steering && isRecord(detail.request)) {
    const prevNote = typeof detail.request.note === "string" ? detail.request.note.trim() : "";
    nextRequest = {
      ...detail.request,
      note: prevNote ? `${prevNote}\n${steering}` : steering,
    };
  }

  const keptSteps = detail.steps
    .slice(0, cutIdx)
    .filter((s) => s.status === "done" && (!steering || !s.id.startsWith("prepare")));

  return {
    format: FORMAT_VERSION,
    id: newRunId,
    kind: detail.kind,
    target: detail.target,
    request: nextRequest,
    state: "running",
    stateHistory: [{ to: "running", reason: "retry", stage: fromStage, at: now }],
    steps: keptSteps,
    usage: emptyUsage(),
    created: now,
    updated: now,
  };
}

/** 恢复已幂等交付的运行：跳过重跑模型直接推进到 awaiting-author。 */
export function applyRecoveredDelivery(
  record: RunRecord,
  action: "resume" | "retry",
  now: string,
): RunRecord {
  const running = transition(record, "running", action, now);
  const delivered = transition(running, "awaiting-author", "deliver", now);
  return {
    ...delivered,
    delivery: record.delivery ?? {
      runId: record.id,
      deliveredPaths: [],
      contentHash: "",
      summary: "重启恢复：产物已幂等交付，待作者决定",
    },
  };
}

export function mapRunToHostView(detail: RunDetail): ToolHostRunView {
  const failed = [...detail.steps].reverse().find((s) => s.status === "failed");
  return {
    id: detail.id,
    kind: detail.kind,
    state: detail.state,
    updated: detail.updated,
    stepsCount: detail.steps.length,
    ...(failed ? { failedStage: failed.id } : {}),
    ...(detail.delivery?.summary ? { summary: detail.delivery.summary } : {}),
    ...(detail.error ? { error: detail.error.message } : {}),
  };
}

export function createSessionToolHost(deps: {
  target: Target;
  startRun(target: Target, kind: string, request: unknown): Promise<{ runId: string }>;
  getRun(ref: { target: Target; runId: string }): Promise<RunDetail | null>;
  listRuns(target: Target): Promise<RunDetail[]>;
  emit(event: DesktopEvent): void;
  focusOf(
    raw: Record<string, string>,
  ): NonNullable<Extract<DesktopEvent, { kind: "navigate" }>["focus"]>;
  assertWritable(): void;
}): ToolHost {
  const { target } = deps;
  return {
    async startPipeline(kind, request) {
      deps.assertWritable();
      const ref = await deps.startRun(target, kind, request);
      return { runId: ref.runId, kind };
    },
    navigate: (focus) => deps.emit({ kind: "navigate", target, focus: deps.focusOf(focus) }),
    async inspectRuns(limit = 10, runId?: string) {
      if (runId) {
        const hit = await deps.getRun({ target, runId });
        return hit ? [mapRunToHostView(hit)] : [];
      }
      const list = await deps.listRuns(target);
      return list.slice(0, Math.max(1, limit)).map(mapRunToHostView);
    },
    prefillBrief: (brief: ToolHostBriefDraft) =>
      deps.emit({ kind: "assistant.brief", target, brief }),
    suggestPatch: (patch: ToolHostPatchSuggestion) =>
      deps.emit({ kind: "assistant.patch", target, patch }),
  };
}
