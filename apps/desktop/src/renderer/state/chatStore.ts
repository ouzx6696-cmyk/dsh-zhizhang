/** Agent 会话状态（高频增量独立成 store，含树状分支、缓存遥测、实时子代理轨迹与暂存产物）。 */
import type {
  CacheTelemetry,
  ChatMessage,
  StagedArtifactView,
  SubagentTraceView,
  TaskState,
} from "../../shared/types";
import type {
  CognitivePhaseId,
  ContextUsageView,
  ConversationBranchItem,
  ConversationHandoff,
  ConversationItem,
  ConversationKind,
  ConversationScopeRef,
} from "../../shared/views";
import { createStore, useStoreSelector, useStoreShallow } from "./createStore";

export const EMPTY_CACHE_TELEMETRY: CacheTelemetry = {
  inputTokens: 0,
  cachedTokens: 0,
  cacheWriteTokens: 0,
  hitRate: 0,
};

export interface ChatState {
  scope: string;
  conversationId: string;
  title: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  archived: boolean;
  loadedSkills: string[];
  proposalDecisions: Record<string, "applying" | "applied" | "dismissed">;
  handoffFrom: ConversationHandoff | null;
  compactionEpoch: number;
  activeLeafId: string;
  activeBranchId: string;
  branches: ConversationBranchItem[];
  messages: ChatMessage[];
  total: number;
  busy: boolean;
  stream: string;
  thinkingStream: string;
  task: TaskState | null;
  /** 正在调用的工具名（界面显示中文标签）。 */
  tool: string;
  /** 本轮正在执行的专家子代理轨迹（含并行路线进度）。 */
  activeSubagents: SubagentTraceView[];
  /** 本轮已加载的 Skill 徽标。 */
  liveSkills: string[];
  /** 本轮新暂存的沙箱产物。 */
  liveArtifacts: StagedArtifactView[];
  /** 会话级 KV-Cache 命中率遥测。 */
  cacheTelemetry: CacheTelemetry;
  /** 当前三态隔离认知阶段（番茄：plan 构盘 / write 写手 / edit 审改）。 */
  cognitivePhase: CognitivePhaseId | null;
  cognitivePhaseLabel: string;
  /** 审改态一轮微创止损计数。 */
  revisionRound: number;
  maxRevisionRounds: number;
  revisionCapReached: boolean;
  conversations: ConversationItem[];
  usage: ContextUsageView | null;
  actionPending: "handoff" | "compact" | null;
  ended: { reason: "done" | "cancelled" | "failed"; message?: string } | null;
}

export const emptyChat: ChatState = {
  scope: "",
  conversationId: "",
  title: "",
  archived: false,
  loadedSkills: [],
  proposalDecisions: {},
  handoffFrom: null,
  compactionEpoch: 0,
  activeLeafId: "",
  activeBranchId: "",
  branches: [],
  messages: [],
  total: 0,
  busy: false,
  stream: "",
  thinkingStream: "",
  task: null,
  tool: "",
  activeSubagents: [],
  liveSkills: [],
  liveArtifacts: [],
  cacheTelemetry: EMPTY_CACHE_TELEMETRY,
  cognitivePhase: null,
  cognitivePhaseLabel: "",
  revisionRound: 0,
  maxRevisionRounds: 1,
  revisionCapReached: false,
  conversations: [],
  usage: null,
  actionPending: null,
  ended: null,
};

export const chatStore = createStore<ChatState>(emptyChat);

export function useChat<R>(selector: (state: ChatState) => R): R {
  return useStoreSelector(chatStore, selector);
}

export function useChatShallow<R extends Record<string, unknown>>(
  selector: (state: ChatState) => R,
): R {
  return useStoreShallow(chatStore, selector);
}
