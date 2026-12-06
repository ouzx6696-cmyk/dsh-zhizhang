/**
 * IPC 结果与推送里用到的视图类型（主进程产出，渲染层只读）。
 * 写作区命令的结果直接引用 @zhizhang/workbench/contract，这里不建影子类型。
 */
import type { ErrorCode } from "@zhizhang/core/errors";
import type { StaleLock } from "@zhizhang/core/lock";
import type { PublicSettings } from "./settings.js";
import type { CacheTelemetry, ChatMessage, SubagentTraceView, TaskState } from "./types.js";

export type Mode = "fanqie" | "toutiao";

/** 作用目标：番茄为作品目录，头条为文章目录，拆书库为库根（mode=fanqie）。 */
export interface Target {
  mode: Mode;
  path: string;
  subId?: string;
}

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

export interface WorkspaceRoots {
  fanqie: string;
  toutiao: string;
  library: string;
}

export interface WorkspaceStatus {
  /** 写作文件夹；未设置时为空串。 */
  root: string;
  configured: boolean;
  readonly: boolean;
  owner?: string;
  roots: WorkspaceRoots;
}

export interface TargetItem {
  target: Target;
  label: string;
  premise?: string;
  kind: "work" | "article" | "library";
  status?: string;
  updated?: string;
  wordCount?: number;
  chapterCount?: number;
  finalCount?: number;
  pendingBible?: number;
  qaScore?: number;
  genre?: string;
  driver?: string;
  profile?: string;
  scale?: string;
  tags?: string[];
  pinned?: boolean;
  archived?: boolean;
}

export type UpdateAction = "status" | "check" | "download" | "install";

export type UpdateStatus =
  | { state: "unavailable"; version: string; reason: "unpacked" | "disabled" }
  | { state: "idle" | "checking" | "latest"; version: string }
  | {
      state: "available" | "downloading" | "ready";
      version: string;
      next: string;
      notes?: string;
      percent?: number;
    }
  | { state: "error"; version: string; code: ErrorCode; message: string };

export interface SettingsIssue {
  code: ErrorCode;
  message: string;
  path?: string;
}

export interface AppStateView {
  version: string;
  platform: string;
  settings: PublicSettings;
  /** settings.json 无法解析时给出原因；此时运行在默认设置上，作者可选择重置。 */
  settingsIssue?: SettingsIssue;
  workspace: WorkspaceStatus;
  updates: UpdateStatus;
  recent: TargetItem[];
}

export interface RunningRow {
  target: Target;
  conversationId?: string;
  source: "agent";
  since: string;
  subagents?: number;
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
}

export type ConversationManageAction =
  | { action: "rename"; conversationId: string; title: string }
  | { action: "archive"; conversationId: string; archived: boolean }
  | { action: "delete"; conversationId: string }
  | {
      action: "decide_proposal";
      conversationId: string;
      proposalId: string;
      decision: "pending" | "applied" | "dismissed";
    };

export interface SessionHandoffOptions {
  conversationId?: string;
  title?: string;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
  instructions?: string;
}

export interface SessionHandoffResult {
  conversation: ConversationItem;
  summary: string;
}

export interface SessionSend {
  text: string;
  conversationId?: string;
  focus?: Focus;
  /** 可选：通过 `/` 菜单显式触发的 Skill id（如 "write-chapter"）。 */
  skillCommand?: string;
}

export interface ConversationItem {
  id: string;
  title: string;
  updated: string;
  messages: number;
  current: boolean;
  kind?: ConversationKind;
  scopeRef?: ConversationScopeRef;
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
  proposalDecisions?: Record<string, "applied" | "dismissed">;
  handoffFrom?: ConversationHandoff;
  compactionEpoch?: number;
  activeLeafId: string;
  activeBranchId?: string;
  branches: ConversationBranchItem[];
  messages: ChatMessage[];
  total: number;
  busy: boolean;
  /** 进行中的主 Agent 正文流式增量。 */
  stream: string;
  /** 进行中的主 Agent 思考链增量。 */
  thinkingStream?: string;
  task?: TaskState;
  cacheTelemetry: CacheTelemetry;
  activeSubagents: SubagentTraceView[];
  /** 解析磁盘会话时检测到的局部损坏告警（供界面提醒，不静默截短）。 */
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
  tokensBefore: number;
  tokensAfter: number;
  summary: string;
}

export interface ModelTestInput {
  connectionId: string;
  model: string;
  /** 未保存的草稿连接：带上即按草稿测试，apiKey 省略时沿用已存密钥。 */
  draft?: import("./settings.js").ConnectionInput;
}

export interface ModelTestResult {
  latencyMs: number;
  model: string;
}

export interface ModelCatalogEntry {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
}

export interface ModelCatalogView {
  source: "pi" | "endpoint";
  models: ModelCatalogEntry[];
}

export type ExportFormat = "txt" | "docx" | "md" | "copy";

export interface ExportRequest {
  format: ExportFormat;
  /** 番茄：只导出已定稿章节（缺省 true）。 */
  finalOnly?: boolean;
  /** 番茄：章节编号格式（缺省 arabic）。 */
  numberFormat?: "chinese" | "arabic";
  /** 番茄：严格导出预检门禁（默认 false）。 */
  strict?: boolean;
  /** 番茄：预览导出跳过严格阻塞。 */
  preview?: boolean;
  /** 头条：导出交稿单而不是最新草稿。 */
  includeDelivery?: boolean;
}

export type ExportResult =
  | { file: string; count: number; downloadUrl?: string; fileName?: string }
  | { copied: true; chars: number; content?: string }
  | null;

export type DiagnosticsResult = {
  file: string;
  downloadUrl?: string;
  fileName?: string;
} | null;

export interface BackupResult {
  dir: string;
  sources: string[];
}

export interface PendingIntentView {
  dir: string;
  id: string;
}

export interface PendingMergeView {
  workPath: string;
  backupDir: string;
  keptChapterId: string;
  remainingSteps: string[];
  createdAt: string;
}

export interface StorageHealth {
  root: string;
  readonly: boolean;
  staleLocks: StaleLock[];
  pendingIntents: PendingIntentView[];
  pendingMerges?: PendingMergeView[];
}

export type RecoverAction =
  | { kind: "clear-lock"; lockDir: string }
  | { kind: "replay-intents"; dir: string }
  | { kind: "resume-merge"; workPath: string; backupDir: string }
  | { kind: "rollback-merge"; workPath: string; backupDir: string };

export interface OpenedText {
  path: string;
  name: string;
  content: string;
  encoding: "utf-8" | "gbk";
}

export interface FetchedSource {
  url: string;
  date: string;
  text: string;
}

export interface LearningView {
  patterns: Array<{
    signature: string;
    kind: string;
    condition: string;
    change: string;
    count: number;
    promoted: boolean;
    status?: string;
    examples: Array<{ before: string; after: string; chapter?: string }>;
  }>;
  rules: Array<{ id: string; condition: string; change: string; why: string }>;
}
