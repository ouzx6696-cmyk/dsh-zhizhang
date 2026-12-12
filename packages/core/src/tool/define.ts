import type {
  StagedArtifactNotice,
  SubagentSpawnRequest,
  SubagentSpawnResult,
} from "../agent/types.js";
import type { Clock } from "../clock.js";
import type { ErrorCode } from "../errors/codes.js";
import type { LockService } from "../lock/service.js";
import { toJsonSchema, type JsonSchema, type Parser } from "../schema/parse.js";
import type { SkillRoots } from "../skills/loader.js";
import type { Role } from "./roles.js";

export type { JsonSchema };

export interface ToolHostPatchSuggestion {
  chapterId?: string;
  articleId?: string;
  quote: string;
  replacement: string;
  rationale: string;
}

/**
 * 宿主为 Agent 工具提供的协作能力：
 * - 跳转/聚焦中栏稿纸画布（navigate）
 * - 通知暂存产物就绪以点亮 Diff（stageArtifact）
 * - 推送原地红删绿增局部建议（suggestPatch）
 * - 派发隔离/并行子代理（spawnSubagent）
 * - 通知工作区变更范围触发刷新（notifyWorkspaceChanged）
 */
export interface ToolHost {
  navigate(focus: Record<string, string>): void;
  stageArtifact(artifact: StagedArtifactNotice): void;
  suggestPatch(patch: ToolHostPatchSuggestion): void;
  spawnSubagent(req: SubagentSpawnRequest): Promise<SubagentSpawnResult>;
  notifyWorkspaceChanged(scope: string): void;
}

export interface ToolCtx {
  workspaceRoot: string;
  withWriteLease?<T>(task: () => Promise<T>): Promise<T>;
  readonly: boolean;
  sessionId?: string;
  signal?: AbortSignal;
  skillRoots?: SkillRoots;
  stylePack?: string;
  libraryRoot?: string;
  collaborationMode?: "standard" | "flow";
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
  /** 纯只读工具可单轮并发批处理，并自动暴露给无头只读 MCP Server（当 hostOnly 为假时）。 */
  readonly?: boolean;
  writesWorkspace?: boolean;
  /** 仅限桌面/Web 宿主 UI 会话使用的工具（依赖 host 回调或生成交互提案卡），严禁暴露给无头 MCP Server。 */
  hostOnly?: boolean;
  /** 可选工具结果最大字符数上限，用于 Manus 双态裁剪避免撑爆主上下文。 */
  maxResultChars?: number;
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
