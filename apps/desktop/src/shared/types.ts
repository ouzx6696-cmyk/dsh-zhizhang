/** 主进程与渲染层共用的 Agent 会话、子代理轨迹、暂存产物与提案类型（同源于 @zhizhang/agent）。 */
export type {
  ActionProposal,
  ChatMessage,
  ProposalField,
  ProposalKind,
  StagedArtifactView,
  SubagentBranchView,
  SubagentTraceView,
  TaskEndReason,
  TaskState,
  ToolCallView,
} from "@zhizhang/agent";
export type { CacheTelemetry } from "@zhizhang/core/agent";
export type { SubagentKind } from "@zhizhang/core/tool";
