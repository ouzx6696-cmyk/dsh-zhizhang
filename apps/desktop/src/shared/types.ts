/** 主进程与渲染层共用的 Agent 会话、子代理轨迹、暂存产物与提案类型。 */
import type { CacheTelemetry } from "@zhizhang/core/agent";
import type { SubagentKind } from "@zhizhang/core/tool";

export type { CacheTelemetry, SubagentKind };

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
};

/** 工具调用的界面显示名由渲染层按 name 取（见 context.ts toolLabel）。 */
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

/** 子代理委派折叠卡视图。 */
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
}

/** 沙箱暂存产物卡视图（候选稿 / 规划草案 / 文章草稿 / 交稿草案）。 */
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

export type ProposalKind =
  | "fanqie.bible"
  | "fanqie.outline"
  | "fanqie.chapter"
  | "fanqie.work.settings"
  | "fanqie.plan.promote"
  | "fanqie.chapter.review"
  | "fanqie.chapter.finalize"
  | "fanqie.chapter.merge"
  | "fanqie.library.bind"
  | "fanqie.library.save"
  | "toutiao.source"
  | "toutiao.transition"
  | "toutiao.deliver";

/** Agent 整理好的结构化落盘提案：对话区展示确认卡，作者点击确认后再经单源命令落盘。 */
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
  /** PI Tree Session 父节点 id（用于对话分叉）。 */
  parentId?: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: number;
  /** 推理模型的思考链（界面默认折叠展示）。 */
  thinking?: string;
  /** 本轮通过 skill_load 加载的 Skill id 列表。 */
  skillsLoaded?: string[];
  /** 本条回复里调用过的原子工具。 */
  tools?: ToolCallView[];
  /** 本条回复里委派过的专家子代理。 */
  subagents?: SubagentTraceView[];
  /** 本条回复里暂存到沙箱的产物卡。 */
  artifacts?: StagedArtifactView[];
  /** 需要作者确认后正式落盘的结构化提案卡。 */
  proposals?: ActionProposal[];
  /** 本条回复结束时的会话缓存遥测。 */
  cacheTelemetry?: CacheTelemetry;
};
