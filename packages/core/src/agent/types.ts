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

export interface SubagentRoleConfig {
  kind: SubagentKind;
  tier: ModelTier;
  title: string;
  systemPrompt: string;
  allowedTools: readonly string[];
  maxRounds: number;
  thinking?: "off" | "low" | "high";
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
 */
export interface ModeAgentSpec<M extends string = string> {
  mode: M;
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
