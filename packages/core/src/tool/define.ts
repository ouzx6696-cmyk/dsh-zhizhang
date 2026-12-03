import type { Clock } from "../clock.js";
import type { ErrorCode } from "../errors/codes.js";
import type { LockService } from "../lock/service.js";
import type { ProfileRoots } from "../methods/profiles.js";
import { toJsonSchema, type JsonSchema, type Parser } from "../schema/parse.js";
import type { Role } from "./roles.js";

export type { JsonSchema };

export interface ToolHostRunView {
  id: string;
  kind: string;
  state: string;
  updated: string;
  stepsCount: number;
  failedStage?: string;
  summary?: string;
  error?: string;
}

export interface ToolHostBriefDraft {
  chapterId?: string;
  goal?: string;
  beats?: string;
  keep?: string;
  avoid?: string;
}

export interface ToolHostPatchSuggestion {
  chapterId: string;
  quote: string;
  replacement: string;
  rationale: string;
}

/**
 * 宿主为助手工具提供的能力：工具只能发起流水线、读取运行态、预填任务单、提出行内建议或请求界面跳转，
 * 严禁直接改写磁盘正文或设定集。流水线与建议均由作者在界面中决定是否采纳。
 */
export interface ToolHost {
  startPipeline(kind: string, request: unknown): Promise<{ runId: string; kind: string }>;
  navigate(focus: Record<string, string>): void;
  inspectRuns?(limit?: number, runId?: string): Promise<ToolHostRunView[]>;
  prefillBrief?(brief: ToolHostBriefDraft): void;
  suggestPatch?(patch: ToolHostPatchSuggestion): void;
}

export interface ToolCtx {
  workspaceRoot: string;
  readonly: boolean;
  signal?: AbortSignal;
  profileRoots?: ProfileRoots;
  libraryRoot?: string;
  host?: ToolHost;
  lock?: LockService;
  clock?: Clock;
}

export interface ToolSpec<A, V extends object> {
  name: string;
  description: string;
  params: Parser<A>;
  jsonSchema?: JsonSchema;
  roles: readonly Role[];
  /** 标记为纯只读工具时，助手单轮可并发执行多个只读调用。 */
  readonly?: boolean;
  /** 仅限桌面/Web 宿主 UI 会话使用的工具（依赖 host 回调或生成交互提案卡），不暴露给无头 MCP Server。 */
  hostOnly?: boolean;
  run(args: NoInfer<A>, ctx: ToolCtx): Promise<V>;
  render?(value: V): string;
}

export interface ToolDefinition<A = unknown, V extends object = object> extends Omit<
  ToolSpec<A, V>,
  "jsonSchema"
> {
  jsonSchema: JsonSchema;
}

export type ToolResult<V extends object = object> =
  ({ ok: true } & V) | { ok: false; code: ErrorCode; message: string };

export function defineTool<A, V extends object>(spec: ToolSpec<A, V>): ToolDefinition<A, V> {
  return {
    ...spec,
    jsonSchema: spec.jsonSchema ?? toJsonSchema(spec.params),
  };
}
