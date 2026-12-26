/**
 * 会话层自己的类型：PI Tree Session 持久化格式与“可调用工具的模型端口”。
 * PI SDK 的类型不出 pi-adapter.ts；这里的接口由 pi-adapter 实现，测试用假端口实现。
 */
import type { AgentUsage, CognitivePhaseId, ModeTarget } from "@zhizhang/core/agent";
import type { TokenUsage } from "@zhizhang/core/model";
import type { FormatVersion } from "@zhizhang/core/paths";
import type { ConversationHandoff, ConversationKind, ConversationScopeRef } from "./contracts.js";
import type { StructuredCompactionState } from "./compaction-state.js";

export type JsonArgs = Record<string, unknown>;

export interface AgentToolCall {
  id: string;
  name: string;
  args: JsonArgs;
}

export type AgentMessage =
  | {
      role: "user";
      id: string;
      parentId?: string;
      text: string;
      at: number;
      /** 产生该消息时所在的认知阶段；离开私有阶段后仅供作者消息保留。 */
      phase?: CognitivePhaseId;
      /** 私有阶段产生的代理/工具消息，离开该阶段后不得回放。 */
      private?: boolean;
    }
  | {
      role: "assistant";
      id: string;
      parentId?: string;
      phase?: CognitivePhaseId;
      private?: boolean;
      text: string;
      /** 推理模型的思考过程文本（仅供界面折叠展示，跨供应商回放时不作为正文发送）。 */
      thinking?: string;
      toolCalls: AgentToolCall[];
      at: number;
      /** 生成该回复的连接与模型；同一连接回放时可原样带回思考签名。 */
      origin?: { connection: string; model: string };
      raw?: unknown;
    }
  | {
      role: "tool";
      id: string;
      parentId?: string;
      phase?: CognitivePhaseId;
      private?: boolean;
      hostText?: string;
      callId: string;
      name: string;
      text: string;
      isError: boolean;
      at: number;
    }
  | {
      role: "summary";
      pendingCards?: unknown[];
      id: string;
      parentId?: string;
      phase?: CognitivePhaseId;
      private?: boolean;
      text: string;
      at: number;
      replaced: number;
    };

export interface AssistantToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AssistantTurnRequest {
  connection: string;
  model: string;
  system: string;
  messages: AgentMessage[];
  tools: AssistantToolSpec[];
  maxOutput?: number;
  thinking?: "off" | "low" | "high";
  temperature?: number;
  /** 稳定会话标识，供 PI 开启供应商侧提示词缓存与路由亲和。 */
  sessionId?: string;
  cacheRetention?: "none" | "short" | "long";
}

export type AssistantTurnEvent =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_call"; name: string }
  | { type: "activity" };

export interface TurnUsage extends TokenUsage {
  cachedInput: number;
}

export type AssistantStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export interface AssistantTurnAnswer {
  text: string;
  thinking?: string;
  stopReason?: AssistantStopReason;
  toolCalls: AgentToolCall[];
  usage: TurnUsage;
  cost: number | null;
  raw?: unknown;
}

/** 一轮“可调用工具”的模型请求；由 pi-adapter 用 PI streamSimple 实现。 */
export interface AssistantPort {
  turn(
    request: AssistantTurnRequest,
    signal: AbortSignal,
    on: (event: AssistantTurnEvent) => void,
  ): Promise<AssistantTurnAnswer>;
}

export interface ConversationBranchMeta {
  id: string;
  label: string;
  leafId: string;
  at: number;
  /** 本分支最近一次写入的动态状态摘要，防止切换分叉后丢失 <workspace_delta>。 */
  lastDeltaSnapshot?: string;
  /** 本分支专属的结构化纪元压缩账单，确保分叉间互不污染。 */
  compactionState?: StructuredCompactionState;
  /** 本分支当前激活的认知阶段标识（如 plan / write / edit）。 */
  cognitivePhase?: CognitivePhaseId;
  /** 本分支按对象作用域记录的当前阶段审改轮次计数。 */
  revisionRounds?: Record<string, number>;
}

/** PI Tree Session 持久化记录：含冻结前缀锚点、树状节点与累计缓存遥测。 */
export interface ConversationFile {
  format: FormatVersion;
  id: string;
  target: ModeTarget;
  title: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  archived?: boolean;
  /** 本会话曾经通过 skill_load 加载过的 Skill id 列表（供结构化压缩保活）。 */
  loadedSkills?: string[];
  /** 已裁决的结构化提案卡决定（随会话持久化，避免依赖易失的浏览器本地存储）。 */
  proposalDecisions?: Record<string, "applying" | "applied" | "dismissed">;
  /** 最近一次结构化纪元压缩账单（增量合并防递归漂移）。 */
  compactionState?: StructuredCompactionState;
  /** 单分支会话顶层认知阶段镜像（多分支以 branches[].cognitivePhase 为准）。 */
  cognitivePhase?: CognitivePhaseId;
  /** 单分支会话顶层审改轮次镜像（多分支以 branches[].revisionRounds 为准）。 */
  revisionRounds?: Record<string, number>;
  /** 若由上一会话沉淀交接而来，记录交接胶囊与来源 id。 */
  handoffFrom?: ConversationHandoff;
  /** 仅内存态：解析磁盘会话时检测到的局部损坏告警（保存时剥离）。 */
  parseWarnings?: string[];
  /** 当前分支处于带 privateHistory 的认知阶段时记录其 id；用于标记新消息。 */
  privateHistoryPhase?: CognitivePhaseId;
  created: string;
  updated: string;
  /** Tier 0 冻结技能索引：首轮捕获并持久化，避免中途增删用户技能破坏会话 KV-Cache。 */
  frozenSkillIndex?: string;
  /** Tier 1 会话冻结锚点：仅首次创建时捕获，会话中途绝不原地修改以维持 KV-Cache 前缀字节稳定。 */
  frozenAnchor: string;
  /** 上一轮磁盘/规则/只读状态摘要，用于计算增量 <workspace_delta>。 */
  lastDeltaSnapshot: string;
  /** 当前活跃叶节点 id；空串表示空对话。 */
  activeLeafId: string;
  /** 当前活跃分支 id（解决分叉点与父分支共享 leafId 时的歧义）。 */
  activeBranchId?: string;
  /** 节点表：按 node.id 索引，通过 parentId 形成树结构。 */
  nodes: Record<string, AgentMessage>;
  /** 命名分支（含主线与分叉线）。 */
  branches: ConversationBranchMeta[];
  /** 累计用量与缓存统计。 */
  usage: AgentUsage;
}
