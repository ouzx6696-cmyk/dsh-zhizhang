/**
 * 传输无关的 RPC 分发器：Electron ipcMain 与 Web HTTP+SSE 共用同一套参数校验、只读门禁与服务调用。
 */
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError, classify, serializeError } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";
import { COMMAND_POLICY } from "@zhizhang/workbench/contract";
import type { DesktopEvent } from "../../shared/events.js";
import type {
  IpcArgs,
  IpcChannel,
  IpcResult,
  RendererDiagnosticReport,
  Reply,
} from "../../shared/ipc.js";
import type {
  AppStateView,
  BackupResult,
  LearningView,
  Target,
  UpdateAction,
  UpdateStatus,
  WorkspaceStatus,
} from "../../shared/views.js";
import { readSource } from "../../network.js";
import type { SessionManager } from "@zhizhang/agent";
import { dispatchWorkbenchCommand, type CommandCtx } from "../commands.js";
import type { ModelServices } from "../models.js";
import { isMode } from "../modes.js";
import type { HostPlatform } from "../platform.js";
import type { ConfigService } from "../services/config.js";
import { exportTarget } from "../services/export.js";
import type { createStorageHealth } from "../services/storage-health.js";
import { describeTarget, listTargets, recentTargets, rememberTarget } from "../services/targets.js";
import type { WorkspaceService } from "../services/workspace.js";
import { IPC_PARSERS } from "./parsers.js";

export interface MainServices {
  version: string;
  stateRoot?: string;
  clock: Clock;
  host: HostPlatform;
  emit(event: DesktopEvent): void;
  config: ConfigService;
  workspace: WorkspaceService;
  openWorkspace(root: string): Promise<WorkspaceStatus>;
  sessions: SessionManager<Target>;
  models: ModelServices;
  storage: ReturnType<typeof createStorageHealth>;
  commands: CommandCtx;
  backup: { start(output: string): Promise<BackupResult>; cancel(): void };
  diagnostics(file: string): Promise<void>;
  reportDiagnostic?(entry: RendererDiagnosticReport): void;
  updates(action: UpdateAction): Promise<UpdateStatus> | UpdateStatus;
  learning(target: Target): Promise<LearningView>;
}

export interface RpcDispatcher {
  has(channel: string): channel is IpcChannel;
  invoke<K extends IpcChannel>(channel: K, rawArgs: unknown[]): Promise<Reply<IpcResult<K>>>;
}

type HandlerMap = {
  [K in IpcChannel]: (...args: IpcArgs<K>) => Promise<IpcResult<K>> | IpcResult<K>;
};

export function toErrorReply<T>(error: unknown): Reply<T> {
  const serialized = serializeError(classify(error));
  return {
    ok: false,
    error: {
      code: serialized.code,
      message: serialized.message,
      ...(serialized.data !== undefined ? { data: serialized.data } : {}),
    },
  };
}

export function createRpcHandlers(s: MainServices): RpcDispatcher {
  async function state(): Promise<AppStateView> {
    const workspace = s.workspace.status();
    const issue = s.config.issue();
    return {
      version: s.version,
      platform: s.host.platform,
      settings: s.config.publicSettings(),
      ...(issue ? { settingsIssue: issue } : {}),
      workspace,
      updates: await s.updates("status"),
      recent: workspace.root
        ? await recentTargets(workspace.roots, {
            stateRoot: s.stateRoot,
            readonly: workspace.readonly,
          })
        : [],
    };
  }

  const handlers: HandlerMap = {
    async "workbench.call"(call) {
      const policy = COMMAND_POLICY[call.command];
      if (policy.access === "write") s.workspace.assertWritable();
      const result = await dispatchWorkbenchCommand(call, s.commands);
      if (policy.refresh) {
        const rawInput: unknown = call.input;
        const input = isRecord(rawInput) ? rawInput : undefined;
        const pathOf = (key: string) => (input && typeof input[key] === "string" ? input[key] : "");
        const targetPath =
          pathOf("work") || pathOf("articleDir") || pathOf("root") || pathOf("libraryRoot");
        const explicitMode = pathOf("mode");
        const rawMode = explicitMode
          ? explicitMode
          : call.command.startsWith("toutiao.")
            ? "toutiao"
            : call.command.startsWith("fanqie.") || call.command.startsWith("library.")
              ? "fanqie"
              : "";
        if (!isMode(rawMode)) {
          throw new AppError("input.invalid", `不支持的写作模式：${rawMode || call.command}`, {
            command: call.command,
            mode: rawMode,
          });
        }
        const revision = `${call.command}:${s.clock.now()}`;
        const scopes = [policy.refresh, ...(policy.extraRefresh ?? [])];
        for (const scope of scopes) {
          s.emit({
            kind: "workspace.changed",
            target: { mode: rawMode, path: targetPath },
            revision,
            scope,
          });
        }
      }
      return result;
    },

    "session.view"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.view(target, options);
    },
    "session.send"(target, message) {
      s.workspace.assertInside(target.path);
      return s.sessions.send(target, message);
    },
    "session.steer"(target, { text, conversationId }) {
      s.workspace.assertInside(target.path);
      return s.sessions.steer(target, text, conversationId);
    },
    "session.fork"(target, { fromMessageId, label, conversationId }) {
      s.workspace.assertInside(target.path);
      return s.sessions.fork(target, fromMessageId, label, conversationId);
    },
    "session.stop"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.stop(target, options?.conversationId);
    },
    "session.list"(target) {
      s.workspace.assertInside(target.path);
      return s.sessions.list(target);
    },
    "session.new"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.newConversation(target, options);
    },
    "session.manage"(target, action) {
      s.workspace.assertWritable();
      s.workspace.assertInside(target.path);
      return s.sessions.manage(target, action);
    },
    "session.handoff"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.handoff(target, options);
    },
    "session.usage"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.usage(target, options?.conversationId);
    },
    "session.compact"(target, options) {
      s.workspace.assertInside(target.path);
      return s.sessions.compact(target, options.instructions, options.conversationId);
    },
    "session.running": () => s.sessions.running(),

    "settings.get": () => s.config.publicSettings(),
    async "settings.save"(patch) {
      if (s.host.kind === "web" && patch.skills?.extraDirs?.length) {
        for (const dir of patch.skills.extraDirs) {
          const clean = dir.trim();
          if (clean) s.workspace.assertInside(clean);
        }
      }
      const next = await s.config.savePatch(patch);
      if (patch.skills !== undefined) {
        s.emit({
          kind: "workspace.changed",
          target: { mode: "fanqie", path: s.workspace.status().root || "" },
          revision: `skills:${s.clock.now()}`,
          scope: "skills",
        });
      }
      return next;
    },
    async "settings.reset"() {
      const next = await s.config.reset();
      s.emit({ kind: "notice", code: "settings.reset" });
      s.emit({
        kind: "workspace.changed",
        target: { mode: "fanqie", path: s.workspace.status().root || "" },
        revision: `skills:${s.clock.now()}`,
        scope: "skills",
      });
      return next;
    },

    "models.save": (input) => s.config.saveModels(input),
    "models.test": (input) => s.models.test(input),
    "models.catalog": (request) => s.models.catalog(request),

    "app.state": state,
    async "app.openExternal"(url) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new AppError("input.invalid", "只能打开 HTTP(S) 链接", { field: "url" });
      }
      await s.host.openExternal(parsed.href);
    },
    async "app.openPath"(target) {
      const resolved = s.workspace.assertInside(target);
      await s.host.openPath(resolved);
    },

    "workspace.status": () => s.workspace.status(),
    async "workspace.choose"() {
      const root = await s.host.pickDirectory("选择写作文件夹");
      return root ? s.openWorkspace(root) : null;
    },
    async "workspace.takeOver"({ owner }) {
      const status = await s.workspace.takeOver(owner);
      s.emit({ kind: "workspace.status", status });
      s.emit({ kind: "notice", code: "workspace.taken_over" });
      return status;
    },

    "targets.list": () =>
      listTargets(s.workspace.status().roots, { readonly: s.workspace.status().readonly }),
    async "targets.select"(target) {
      s.workspace.assertInside(target.path);
      const item = await describeTarget(target, s.workspace.status().roots, {
        readonly: s.workspace.status().readonly,
      });
      await rememberTarget(item, s.clock, s.stateRoot);
      return item;
    },

    "export.save"(target, request) {
      s.workspace.assertInside(target.path);
      return exportTarget(target, request, s.commands, {
        kind: s.host.kind,
        pickSave: (defaultName, extension) => s.host.pickSave(defaultName, extension),
        copy: (text) => s.host.copyText(text),
      });
    },
    async "backup.start"() {
      if (!s.workspace.status().root)
        throw new AppError("input.invalid", "请先选择写作文件夹", { field: "workspaceRoot" });
      const output = s.host.pickBackupDir
        ? await s.host.pickBackupDir()
        : await s.host.pickDirectory("选择备份存放位置");
      if (!output) return null;
      const result = await s.backup.start(output);
      s.emit({ kind: "notice", code: "backup.done", data: { dir: result.dir } });
      return result;
    },
    "backup.cancel": () => s.backup.cancel(),
    async "diagnostics.export"() {
      const file = await s.host.pickSave(
        `zhizhang-diagnostics-${s.clock.iso().slice(0, 10)}`,
        "json",
      );
      if (!file) return null;
      await s.diagnostics(file);
      if (s.host.kind === "web") {
        const fileName = path.basename(file);
        return {
          file: fileName,
          fileName,
          downloadUrl: `/api/exports/${encodeURIComponent(fileName)}`,
        };
      }
      return { file };
    },
    "diagnostics.report"(entry) {
      s.reportDiagnostic?.(entry);
    },
    "storage.health": () => s.storage.inspect(),
    "storage.recover": (action) => s.storage.recover(action),
    "updates.check": (action) => s.updates(action),
    "dialog.openText": (options) => s.host.openTextFile(options),
    "source.fetch": (url) => readSource(url),
    "learning.status": (target) => s.learning(target),
  };

  return {
    has(channel: string): channel is IpcChannel {
      return Object.hasOwn(handlers, channel);
    },
    async invoke<K extends IpcChannel>(
      channel: K,
      rawArgs: unknown[],
    ): Promise<Reply<IpcResult<K>>> {
      try {
        if (!Object.hasOwn(handlers, channel)) {
          throw new AppError("ipc.invalid_args", `未知 RPC 通道：${String(channel)}`, {
            channel: String(channel),
          });
        }
        const parse: (args: unknown[]) => IpcArgs<K> = IPC_PARSERS[channel];
        const listener = handlers[channel];
        return { ok: true, value: await listener(...parse(rawArgs)) };
      } catch (error) {
        return toErrorReply(error);
      }
    },
  };
}
