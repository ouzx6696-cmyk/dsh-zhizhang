import type { CacheTelemetry, CognitivePhaseId, ModeTarget } from "@zhizhang/core/agent";
import type { ErrorCode } from "@zhizhang/core/errors";
import type { SubagentKind } from "@zhizhang/core/tool";

export type { CognitivePhaseId };

export type ThinkingLevel = "off" | "low" | "high";
export type CollaborationMode = "standard" | "flow";

export interface ContextSettings {
  enabled: boolean;
  triggerPercent: number;
  budget: number;
  keepRecentTokens: number;
}

export type TaskEndReason = "done" | "cancelled" | "failed";

/** Lead Agent 一轮回复的进度（工具调用、子代理与缓存统计）。 */
export type TaskState = {
  id: string;
  name: string;
  completed: string[];
  current: string;
  waiting: string;
  tokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  cost: number | null;
  startedAt: number;
  endedAt?: number;
  cognitivePhase?: CognitivePhaseId;
  revisionRound?: number;
};

export type ToolCallView = {
  name: string;
  isError: boolean;
  summary?: string;
};

export interface SubagentBranchView {
  label: string;
  status: "running" | "done" | "failed";
  summary?: string;
  candidateId?: string;
  artifactId?: string;
}

export interface SubagentTraceView {
  id: string;
  kind: SubagentKind;
  title: string;
  status: "running" | "done" | "failed" | "cancelled";
  summary?: string;
  stream?: string;
  branches?: SubagentBranchView[];
  cacheHitRate?: number;
  tokens?: number;
  cognitivePhase?: CognitivePhaseId;
}

export interface StagedArtifactView {
  kind: "candidate" | "plan" | "draft" | "delivery";
  id: string;
  title: string;
  chapterId?: string;
  candidateId?: string;
  summary?: string;
}

export interface ProposalField {
  label: string;
  value: string;
}

/** 由各创作模式模块声明的结构化提案类型。 */
export type ProposalKind = string;

export interface ActionProposal {
  id: string;
  kind: ProposalKind;
  title: string;
  summary?: string;
  fields: ProposalField[];
  payload: Record<string, unknown>;
}

export type ChatMessage = {
  id: string;
  parentId?: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: number;
  thinking?: string;
  skillsLoaded?: string[];
  tools?: ToolCallView[];
  subagents?: SubagentTraceView[];
  artifacts?: StagedArtifactView[];
  proposals?: ActionProposal[];
  cacheTelemetry?: CacheTelemetry;
  cognitivePhase?: CognitivePhaseId;
};

export interface FocusSelection {
  text: string;
  paragraphStart?: number;
  paragraphEnd?: number;
}

export interface ContextMention {
  kind: "chapter" | "entity" | "card" | "source";
  id: string;
  label: string;
}

/** 作者当前关注的位置（随用户消息尾部注入 Tier 3，不破坏 System KV-Cache 前缀）。 */
export interface Focus {
  chapter?: string;
  candidate?: string;
  article?: string;
  title?: string;
  workTitle?: string;
  source?: "chapter" | "candidate" | "article" | "split";
  dirty?: boolean;
  selection?: FocusSelection;
  mentions?: ContextMention[];
}

export type ConversationKind =
  "general" | "plan" | "write" | "review" | "ledger" | "health" | "dissect";

export interface ConversationScopeRef {
  volume?: number;
  actId?: string;
  chapterId?: string;
  articleId?: string;
}

export interface ConversationHandoff {
  fromConversationId: string;
  summary: string;
  at: string;
}

export interface SessionNewOptions {
  title?: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  handoffFrom?: ConversationHandoff;
  cognitivePhase?: CognitivePhaseId;
}

export type ConversationManageAction =
  | { action: "rename"; conversationId: string; title: string }
  | { action: "archive"; conversationId: string; archived: boolean }
  | { action: "delete"; conversationId: string }
  | {
      action: "decide_proposal";
      conversationId: string;
      proposalId: string;
      decision: "pending" | "applying" | "applied" | "dismissed";
    };

export interface SessionHandoffOptions {
  conversationId?: string;
  title?: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  instructions?: string;
  cognitivePhase?: CognitivePhaseId;
}

export interface SessionHandoffResult {
  conversation: ConversationItem;
  summary: string;
}

export interface SessionSend {
  text: string;
  conversationId?: string;
  focus?: Focus;
  skillCommand?: string;
  cognitivePhase?: CognitivePhaseId;
}

export interface ConversationItem {
  id: string;
  title: string;
  updated: string;
  messages: number;
  current: boolean;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  cognitivePhase?: CognitivePhaseId;
  archived?: boolean;
  busy?: boolean;
}

export interface ConversationBranchItem {
  id: string;
  leafId: string;
  label: string;
  at: number;
  active: boolean;
}

export interface SessionView {
  conversationId: string;
  title?: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  archived?: boolean;
  loadedSkills?: string[];
  proposalDecisions?: Record<string, "applying" | "applied" | "dismissed">;
  handoffFrom?: ConversationHandoff;
  compactionEpoch?: number;
  cognitivePhase?: CognitivePhaseId;
  cognitivePhaseLabel?: string;
  revisionRound?: number;
  maxRevisionRounds?: number;
  activeLeafId: string;
  activeBranchId?: string;
  branches: ConversationBranchItem[];
  messages: ChatMessage[];
  total: number;
  busy: boolean;
  stream: string;
  thinkingStream?: string;
  task?: TaskState;
  cacheTelemetry: CacheTelemetry;
  activeSubagents: SubagentTraceView[];
  parseWarnings?: string[];
}

export interface ContextUsageView {
  tokens: number;
  window: number;
  percent: number;
  messages: number;
  compactAt: number;
  cacheTelemetry: CacheTelemetry;
}

export interface CompactResult {
  skipped?: "no_history" | "not_smaller" | "window_too_small";
  /** 仅计本次压缩模型用量；即使摘要未采用，也保留实际费用记录。 */
  summaryTokens?: number;
  tokensBefore: number;
  tokensAfter: number;
  summary: string;
}

export interface RunningRow<TTarget extends ModeTarget = ModeTarget> {
  target: TTarget;
  conversationId?: string;
  source: "agent";
  since: string;
  subagents?: number;
}

export type SessionEvent =
  | { type: "busy"; busy: boolean }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "stream_reset" }
  | { type: "message_end"; message: ChatMessage }
  | { type: "tool"; name: string; phase: "start" | "end"; isError?: boolean }
  | { type: "skill_loaded"; skillId: string; title: string; fromSubagent?: SubagentKind }
  | {
      type: "phase_changed";
      phase: CognitivePhaseId;
      label: string;
      previousPhase?: CognitivePhaseId;
      reason: "explicit" | "skill" | "switch" | "bounce_back" | "default";
    }
  | {
      type: "revision_guard";
      round: number;
      maxRounds: number;
      scope?: string;
      capReached: boolean;
    }
  | { type: "subagent"; phase: "start" | "delta" | "end"; trace: SubagentTraceView }
  | { type: "artifact_staged"; artifact: StagedArtifactView }
  | { type: "cache_stats"; telemetry: CacheTelemetry }
  | { type: "steered"; text: string }
  | { type: "task"; task: TaskState }
  | { type: "compacted"; tokensBefore: number; tokensAfter: number }
  | { type: "end"; reason: TaskEndReason; error?: { code: ErrorCode; message: string } };

export type AgentEvent<TTarget extends ModeTarget = ModeTarget> =
  | { kind: "running"; rows: RunningRow<TTarget>[] }
  | { kind: "session"; target: TTarget; conversationId: string; event: SessionEvent };
