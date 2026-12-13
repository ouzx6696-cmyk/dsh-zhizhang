/**
 * IPC 结果与推送里用到的视图类型（主进程产出，渲染层只读）。
 * 写作区命令的结果直接引用 ./contract，这里不建影子类型。
 */
import type { RunningRow as AgentRunningRow } from "@zhizhang/agent";
import type { ErrorCode } from "@zhizhang/core/errors";
import type { StaleLock } from "@zhizhang/core/lock";
import type { PublicSettings } from "./settings.js";

export type {
  CognitivePhaseId,
  CompactResult,
  ContextMention,
  ContextUsageView,
  ConversationBranchItem,
  ConversationHandoff,
  ConversationItem,
  ConversationKind,
  ConversationManageAction,
  ConversationScopeRef,
  Focus,
  FocusSelection,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionNewOptions,
  SessionSend,
  SessionView,
} from "@zhizhang/agent";

export type Mode = "fanqie" | "toutiao";

/** 作用目标：番茄为作品目录，头条为文章目录，拆书库为库根（mode=fanqie）。 */
export interface Target {
  mode: Mode;
  path: string;
  subId?: string;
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
  rhythm?: string;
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

export type RunningRow = AgentRunningRow<Target>;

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
  visibleChapter?: { id: string; revision: string };
  format: ExportFormat;
  /** 番茄：只导出已定稿章节（缺省 true）。 */
  finalOnly?: boolean;
  /** 番茄：章节编号格式（缺省 arabic）。 */
  numberFormat?: "chinese" | "arabic";
  /** 番茄：严格导出预检门禁（默认 false）。 */
  strict?: boolean;
  /** 番茄：严格轨 1 卫生门禁（默认 false）。 */
  strictHygiene?: boolean;
  /** 番茄：预览导出跳过严格阻塞。 */
  preview?: boolean;
  /** 番茄：导出包含楔子/卷首语/番外。 */
  includeExtras?: boolean;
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
  conflict?: boolean;
  dir: string;
  id: string;
}

export interface PendingMergeView {
  rollback?: { revision: string; files: string[] };
  rollbackError?: string;
  rollbackStarted?: boolean;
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
  | { kind: "rollback-merge"; revision: string; workPath: string; backupDir: string };

export interface OpenedText {
  path: string;
  name: string;
  content: string;
  encoding: "utf-8" | "gbk" | "utf-16le" | "utf-16be" | "big5";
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
