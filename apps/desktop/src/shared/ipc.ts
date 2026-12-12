/**
 * 桌面 IPC / RPC 契约（单一来源）：通道 id → 参数/结果类型，以及给渲染层直接用的类型化客户端 DesktopApi。
 * 统一收口为 PI Agent 会话通道（含 steer / fork / running）与 workbench.call。
 */
import { AppError, type ErrorCode } from "@zhizhang/core/errors";
import type { CommandInput, CommandResult, WorkbenchCommand } from "./contract/index.js";
import type { DesktopEvent } from "./events.js";
import type { ModelsInput, PublicSettings, SettingsPatch } from "./settings.js";
import type {
  AppStateView,
  BackupResult,
  CompactResult,
  ContextUsageView,
  ConversationItem,
  ConversationManageAction,
  DiagnosticsResult,
  ExportRequest,
  ExportResult,
  FetchedSource,
  LearningView,
  ModelCatalogView,
  ModelTestInput,
  ModelTestResult,
  OpenedText,
  RecoverAction,
  RunningRow,
  SessionHandoffOptions,
  SessionHandoffResult,
  SessionNewOptions,
  SessionSend,
  SessionView,
  StorageHealth,
  Target,
  TargetItem,
  UpdateAction,
  UpdateStatus,
  WorkspaceStatus,
} from "./views.js";

export type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: ErrorCode; message: string; data?: Record<string, unknown> } };

export interface WorkbenchCall<K extends WorkbenchCommand = WorkbenchCommand> {
  command: K;
  input: unknown;
}

export interface ModelCatalogRequest {
  connectionId: string;
  draft?: ModelTestInput["draft"];
  source: "pi" | "endpoint";
}

export interface RendererDiagnosticReport {
  source: "boundary" | "unhandledrejection" | "window_error";
  name?: string;
  message: string;
  stack?: string;
}

export interface IpcMap {
  "workbench.call": { args: [WorkbenchCall]; result: CommandResult<WorkbenchCommand> };

  "session.view": {
    args: [Target, { conversationId?: string; leafId?: string; branchId?: string; limit?: number }];
    result: SessionView;
  };
  "session.send": { args: [Target, SessionSend]; result: { conversationId: string } };
  "session.steer": {
    args: [Target, { text: string; conversationId?: string }];
    result: { queued: boolean };
  };
  "session.fork": {
    args: [Target, { fromMessageId: string; label?: string; conversationId?: string }];
    result: SessionView;
  };
  "session.stop": { args: [Target, { conversationId?: string }?]; result: void };
  "session.list": { args: [Target]; result: ConversationItem[] };
  "session.new": { args: [Target, SessionNewOptions?]; result: ConversationItem };
  "session.manage": { args: [Target, ConversationManageAction]; result: ConversationItem[] };
  "session.handoff": { args: [Target, SessionHandoffOptions?]; result: SessionHandoffResult };
  "session.usage": { args: [Target, { conversationId?: string }?]; result: ContextUsageView };
  "session.compact": {
    args: [Target, { instructions?: string; conversationId?: string }];
    result: CompactResult;
  };
  "session.running": { args: []; result: RunningRow[] };

  "settings.get": { args: []; result: PublicSettings };
  "settings.save": { args: [SettingsPatch]; result: PublicSettings };
  "settings.reset": { args: []; result: PublicSettings };

  "models.save": { args: [ModelsInput]; result: PublicSettings };
  "models.test": { args: [ModelTestInput]; result: ModelTestResult };
  "models.catalog": { args: [ModelCatalogRequest]; result: ModelCatalogView };

  "app.state": { args: []; result: AppStateView };
  "app.openExternal": { args: [string]; result: void };
  "app.openPath": { args: [string]; result: void };

  "workspace.status": { args: []; result: WorkspaceStatus };
  "workspace.choose": { args: []; result: WorkspaceStatus | null };
  "workspace.takeOver": { args: [{ owner: string }]; result: WorkspaceStatus };

  "targets.list": { args: []; result: TargetItem[] };
  "targets.select": { args: [Target]; result: TargetItem };

  "export.save": { args: [Target, ExportRequest]; result: ExportResult };
  "backup.start": { args: [includeSessions?: boolean]; result: BackupResult | null };
  "backup.cancel": { args: []; result: void };
  "diagnostics.export": { args: []; result: DiagnosticsResult };
  "diagnostics.report": { args: [RendererDiagnosticReport]; result: void };
  "storage.health": { args: []; result: StorageHealth };
  "storage.recover": { args: [RecoverAction]; result: StorageHealth };
  "updates.check": { args: [UpdateAction]; result: UpdateStatus };
  "dialog.openText": {
    args: [{ title?: string; extensions?: string[] }];
    result: OpenedText | null;
  };
  "source.fetch": { args: [string]; result: FetchedSource };
  "learning.status": { args: [Target]; result: LearningView };
}

export type IpcChannel = keyof IpcMap;
export type IpcArgs<K extends IpcChannel> = IpcMap[K]["args"];
export type IpcResult<K extends IpcChannel> = IpcMap[K]["result"];

/** preload 暴露的最小桥：只有类型化调用与事件订阅。 */
export interface DesktopBridge {
  invoke<K extends IpcChannel>(channel: K, ...args: IpcArgs<K>): Promise<Reply<IpcResult<K>>>;
  invokeWorkbench<K extends WorkbenchCommand>(
    command: K,
    input: CommandInput<K>,
  ): Promise<Reply<CommandResult<K>>>;
  subscribe(callback: (event: DesktopEvent) => void): () => void;
}

export function unwrapReply<T>(reply: Reply<T>): T {
  if (reply.ok) return reply.value;
  throw new AppError(reply.error.code, reply.error.message, reply.error.data);
}

/** 渲染层使用的类型化客户端：方法 → 通道一一对应。 */
export interface DesktopApi {
  subscribe(callback: (event: DesktopEvent) => void): () => void;
  workbench<K extends WorkbenchCommand>(
    command: K,
    input: CommandInput<K>,
  ): Promise<CommandResult<K>>;

  sessionView(
    target: Target,
    options?: { conversationId?: string; leafId?: string; branchId?: string; limit?: number },
  ): Promise<SessionView>;
  send(target: Target, message: SessionSend): Promise<{ conversationId: string }>;
  steer(target: Target, text: string, conversationId?: string): Promise<{ queued: boolean }>;
  fork(
    target: Target,
    fromMessageId: string,
    label?: string,
    conversationId?: string,
  ): Promise<SessionView>;
  stop(target: Target, conversationId?: string): Promise<void>;
  conversations(target: Target): Promise<ConversationItem[]>;
  newConversation(target: Target, options?: SessionNewOptions): Promise<ConversationItem>;
  manageConversation(target: Target, action: ConversationManageAction): Promise<ConversationItem[]>;
  handoffConversation(
    target: Target,
    options?: SessionHandoffOptions,
  ): Promise<SessionHandoffResult>;
  contextUsage(target: Target, conversationId?: string): Promise<ContextUsageView>;
  compact(target: Target, instructions?: string, conversationId?: string): Promise<CompactResult>;
  running(): Promise<RunningRow[]>;

  getSettings(): Promise<PublicSettings>;
  saveSettings(patch: SettingsPatch): Promise<PublicSettings>;
  resetSettings(): Promise<PublicSettings>;
  saveModels(input: ModelsInput): Promise<PublicSettings>;
  testModel(input: ModelTestInput): Promise<ModelTestResult>;
  modelCatalog(request: ModelCatalogRequest): Promise<ModelCatalogView>;

  state(): Promise<AppStateView>;
  openExternal(url: string): Promise<void>;
  openPath(target: string): Promise<void>;
  workspaceStatus(): Promise<WorkspaceStatus>;
  chooseWorkspace(): Promise<WorkspaceStatus | null>;
  takeOverWorkspace(owner: string): Promise<WorkspaceStatus>;
  targets(): Promise<TargetItem[]>;
  select(target: Target): Promise<TargetItem>;

  exportFile(target: Target, request: ExportRequest): Promise<ExportResult>;
  backup(includeSessions?: boolean): Promise<BackupResult | null>;
  cancelBackup(): Promise<void>;
  diagnostics(): Promise<DiagnosticsResult>;
  reportDiagnostic(entry: RendererDiagnosticReport): Promise<void>;
  storageHealth(): Promise<StorageHealth>;
  recover(action: RecoverAction): Promise<StorageHealth>;
  updates(action?: UpdateAction): Promise<UpdateStatus>;
  openText(options?: { title?: string; extensions?: string[] }): Promise<OpenedText | null>;
  fetchSource(url: string): Promise<FetchedSource>;
  learning(target: Target): Promise<LearningView>;
}

export function createDesktopApi(bridge: () => DesktopBridge): DesktopApi {
  async function call<K extends IpcChannel>(
    channel: K,
    ...args: IpcArgs<K>
  ): Promise<IpcResult<K>> {
    return unwrapReply(await bridge().invoke(channel, ...args));
  }
  return {
    subscribe: (callback) => bridge().subscribe(callback),
    async workbench<K extends WorkbenchCommand>(command: K, input: CommandInput<K>) {
      return unwrapReply(await bridge().invokeWorkbench(command, input));
    },
    sessionView: (target, options = {}) => call("session.view", target, options),
    send: (target, message) => call("session.send", target, message),
    steer: (target, text, conversationId) =>
      call("session.steer", target, { text, ...(conversationId ? { conversationId } : {}) }),
    fork: (target, fromMessageId, label, conversationId) =>
      call("session.fork", target, {
        fromMessageId,
        ...(label ? { label } : {}),
        ...(conversationId ? { conversationId } : {}),
      }),
    stop: (target, conversationId) =>
      conversationId
        ? call("session.stop", target, { conversationId })
        : call("session.stop", target),
    conversations: (target) => call("session.list", target),
    newConversation: (target, options) =>
      options ? call("session.new", target, options) : call("session.new", target),
    manageConversation: (target, action) => call("session.manage", target, action),
    handoffConversation: (target, options) =>
      options ? call("session.handoff", target, options) : call("session.handoff", target),
    contextUsage: (target, conversationId) =>
      conversationId
        ? call("session.usage", target, { conversationId })
        : call("session.usage", target),
    compact: (target, instructions, conversationId) =>
      call("session.compact", target, {
        ...(instructions !== undefined ? { instructions } : {}),
        ...(conversationId ? { conversationId } : {}),
      }),
    running: () => call("session.running"),
    getSettings: () => call("settings.get"),
    saveSettings: (patch) => call("settings.save", patch),
    resetSettings: () => call("settings.reset"),
    saveModels: (input) => call("models.save", input),
    testModel: (input) => call("models.test", input),
    modelCatalog: (request) => call("models.catalog", request),
    state: () => call("app.state"),
    openExternal: (url) => call("app.openExternal", url),
    openPath: (target) => call("app.openPath", target),
    workspaceStatus: () => call("workspace.status"),
    chooseWorkspace: () => call("workspace.choose"),
    takeOverWorkspace: (owner) => call("workspace.takeOver", { owner }),
    targets: () => call("targets.list"),
    select: (target) => call("targets.select", target),
    exportFile: (target, request) => call("export.save", target, request),
    backup: (includeSessions = false) => call("backup.start", includeSessions),
    cancelBackup: () => call("backup.cancel"),
    diagnostics: () => call("diagnostics.export"),
    reportDiagnostic: (entry) => call("diagnostics.report", entry),
    storageHealth: () => call("storage.health"),
    recover: (action) => call("storage.recover", action),
    updates: (action = "status") => call("updates.check", action),
    openText: (options = {}) => call("dialog.openText", options),
    fetchSource: (url) => call("source.fetch", url),
    learning: (target) => call("learning.status", target),
  };
}
