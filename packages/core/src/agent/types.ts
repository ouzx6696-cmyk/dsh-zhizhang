import type { LockService } from "../lock/service.js";
import type { TokenUsage } from "../model/price.js";
import type { ToolDefinition } from "../tool/define.js";
import type { ModelTier, Role, SubagentKind } from "../tool/roles.js";

export interface ModeTarget {
  mode: string;
  path: string;
  subId?: string;
}

export interface AgentUsage extends TokenUsage {
  cachedInput: number;
  cacheWrite?: number;
  cost?: number | null;
}

export interface CacheTelemetry {
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  hitRate: number;
}

export function emptyAgentUsage(): AgentUsage {
  return { input: 0, cachedInput: 0, output: 0, cacheWrite: 0, cost: 0 };
}

export function addAgentUsage(a: AgentUsage, b: AgentUsage): AgentUsage {
  const cost = a.cost === null || b.cost === null ? null : (a.cost ?? 0) + (b.cost ?? 0);
  return {
    input: a.input + b.input,
    cachedInput: a.cachedInput + b.cachedInput,
    output: a.output + b.output,
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    cost,
  };
}

export function computeCacheTelemetry(usage: AgentUsage): CacheTelemetry {
  const totalInput = usage.input + usage.cachedInput + (usage.cacheWrite ?? 0);
  const hitRate = totalInput > 0 ? Math.round((usage.cachedInput / totalInput) * 1000) / 10 : 0;
  return {
    inputTokens: totalInput,
    cachedTokens: usage.cachedInput,
    cacheWriteTokens: usage.cacheWrite ?? 0,
    hitRate,
  };
}

export interface StagedArtifactNotice {
  kind: "candidate" | "plan" | "draft";
  id: string;
  title: string;
  summary: string;
  chapterId?: string;
  articleId?: string;
  routeGroup?: string;
  routeLabel?: string;
  routeCount?: number;
}

export interface SubagentBranchSpec {
  id: string;
  label: string;
  directive: string;
}

export interface SubagentSpawnRequest {
  kind: SubagentKind;
  task: string;
  skillIds?: string[];
  /** 字节冻结的共享前缀上下文（多路线并行时仅写一次缓存，其余分支复用）。 */
  sharedContext?: string;
  /** 可选并行扇出分支；设置后启用 Shared-Prefix Fan-Out。 */
  branches?: SubagentBranchSpec[];
  maxRounds?: number;
}

export interface SubagentBranchOutcome {
  branchId: string;
  label: string;
  summary: string;
  artifacts: StagedArtifactNotice[];
  proposals?: unknown[];
  usage: AgentUsage;
  ok: boolean;
  error?: string;
}

export interface SubagentSpawnResult {
  kind: SubagentKind;
  title?: string;
  status?: "done" | "failed" | "cancelled";
  summary: string;
  artifacts: StagedArtifactNotice[];
  proposals?: unknown[];
  branches?: SubagentBranchOutcome[];
  usage: AgentUsage;
  cacheHitRate: number;
}

/** 模式声明的认知阶段标识（例如 plan / write / edit），内核不硬编码具体领域词。 */
export type CognitivePhaseId = string;

/** 单个认知阶段的隔离契约（以 Tier-3 尾注生效，不破坏 Tier 0/1 KV-Cache）。 */
export interface CognitivePhasePolicy {
  readonly id: CognitivePhaseId;
  /** 离开此阶段后只交接作者提供的内容，禁止回放代理的推理、工具结果及摘要。 */
  readonly privateHistory?: boolean;
  /** 同一上下文只允许一种对照材料，按规范化文件名匹配。 */
  readonly exclusiveReferences?: readonly string[];
  allowReference?(
    reference: string,
    target: ModeTarget | undefined,
    genre?: string,
  ): Promise<boolean>;
  /** 面向界面与 Tier-3 提示词的阶段名称。 */
  readonly label: string;
  /** 该阶段生效时注入用户消息尾部的简短工作铁律。 */
  readonly directive: string;
  /** 归属该阶段的技能 id 或命令名（用于根据 /skill 自动推断阶段）。 */
  readonly skillIds?: readonly string[];
  /** 在该阶段内禁止混载的技能 id 或命令名。 */
  readonly blockedSkillIds?: readonly string[];
  /** 在该阶段内禁止混载的参考文档名或前缀/子串特征。 */
  readonly blockedReferences?: readonly string[];
  /** 自然归属该阶段的专项子代理角色列表（用于子代理自动继承干净阶段）。 */
  readonly subagentKinds?: readonly SubagentKind[];
  /** 遇到跨阶段缺口/阻塞时的回跳操作指引。 */
  readonly bounceBackHint?: string;
  /** 单对象在当前阶段允许的最大审改轮次上限（例如审改阶段 = 1 轮止损）。 */
  readonly maxRevisionRounds?: number;
}

/** 模式向内核注册的认知阶段隔离规范。 */
export interface CognitivePhaseSpec {
  readonly phases: readonly CognitivePhasePolicy[];
  readonly defaultPhase?: CognitivePhaseId;
  resolvePhaseForSkill?(skillIdOrCommand: string): CognitivePhaseId | undefined;
}

/** 工具输出对阶段审改轮次护栏的结构化信号。 */
export interface RevisionToolSignal {
  /** 关联对象作用域（如章节/稿件 id），用于按对象独立计数。 */
  scope?: string;
  /** 是否触发了必须修订的阻断红线（非阻断漂移建议应为 false）。 */
  requiresRevision: boolean;
  /** 本次工具调用本身是否构成一轮已执行的修订/暂存尝试。 */
  isRevisionAttempt?: boolean;
  /** 达到轮次上限时追加给代理的自定义止损提示。 */
  capReachedHint?: string;
}

export interface SubagentRoleConfig {
  kind: SubagentKind;
  tier: ModelTier;
  title: string;
  systemPrompt: string;
  allowedTools: readonly string[];
  maxRounds: number;
  thinking?: "off" | "low" | "high";
  /** 可选：该子代理固定运行的认知阶段（缺省按 ModeAgentSpec.phases.subagentKinds 匹配）。 */
  phase?: CognitivePhaseId;
}

export interface WorkspaceDeltaSnapshot {
  hash: string;
  text: string;
}

/**
 * 一种写作模式向统一 PI Agent 内核注册的完整契约：
 * - 正交原子工具集（按 role 过滤）
 * - 5 类专项子代理角色定义
 * - 静态模式规则与会话级冻结锚点（Tier 1）
 * - 增量变化检测（以尾部 Delta 注入，永不破坏前缀缓存）
 * - 可选认知阶段隔离规范与审改轮次护栏信号提取
 */
export interface CanvasFocusField {
  readonly key: string;
  readonly description: string;
}

export interface AgentTaskRoute {
  readonly id: string;
  readonly skillId: string;
  readonly phase: CognitivePhaseId;
  readonly requiredDocs: readonly string[];
  readonly conditionalDocs: readonly string[];
  readonly allowedTools: readonly string[];
  readonly deliverable: string;
  readonly stop: string;
}

export interface ModeAgentSpec<M extends string = string> {
  resolveTask?(command: string): AgentTaskRoute | undefined;
  mode: M;
  /** 模式显示名称。 */
  label?: string;
  /** 工作区模式目录名。 */
  workspaceDirName?: string;
  /** 兼容态外部技能映射提示条（按工具职责映射）。 */
  compatToolMap?: readonly string[];
  /** 触发产物暂存回执与收束汇总的暂存工具名。 */
  stagingToolNames?: readonly string[];
  /** 该模式会产出的提案 kind 白名单。 */
  proposalKinds?: readonly string[];
  /** 画布聚焦（canvas_focus）支持的参数定义。 */
  canvasFocusParams?: readonly CanvasFocusField[];
  /** 可选：认知阶段隔离规范（在 Tier-3 注入指令并在 skill_load / 子代理 / 压缩保活中执行隔离）。 */
  phases?: CognitivePhaseSpec;
  /** 可选：从工具输出 JSON 中识别审改轮次护栏信号。 */
  inspectToolResult?(
    toolName: string,
    parsedOutput: Record<string, unknown>,
  ): RevisionToolSignal | undefined;
  /** 根据技能命令推断默认会话类别。 */
  inferConversationKind?(skillCommand: string): string | undefined;
  tools(role: Role, target: ModeTarget): ToolDefinition[];
  subagents(target: ModeTarget): Record<SubagentKind, SubagentRoleConfig>;
  systemRules: readonly string[];
  buildWorkAnchor(target: ModeTarget, lock?: LockService): Promise<string>;
  buildDeltaSnapshot?(
    target: ModeTarget,
    lock?: LockService,
    options?: { readonly?: boolean },
  ): Promise<WorkspaceDeltaSnapshot>;
  resolveStylePack?(target: ModeTarget): Promise<string | undefined>;
}
