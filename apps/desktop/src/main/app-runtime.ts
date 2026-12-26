/**
 * 宿主无关的应用组合根：
 * 装配核心服务（配置、写作区、2 档模型网关、统一 PI Agent 会话与子代理内核、技能库、健康与备份）。
 * Electron 主进程与 Web 预览服务器共同复用此组合根，零 Electron 依赖。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import { closeAllIndexDbs } from "@zhizhang/core/index-db";
import { createLockService, createSerialRunner } from "@zhizhang/core/lock";
import type { ToolHost } from "@zhizhang/core/tool";
import { invalidateSkillCache } from "@zhizhang/core/skills";
import { APP_VERSION } from "@zhizhang/core/version";
import { commands as fanqie, createLearningStore } from "@zhizhang/fanqie";
import type { ChangeScope, DesktopEvent } from "../shared/events.js";
import type {
  Focus,
  Mode,
  Target,
  UpdateAction,
  UpdateStatus,
  WorkspaceStatus,
} from "../shared/views.js";
import { createConversationStore, createSessionManager } from "@zhizhang/agent";
import type { CommandCtx } from "./commands.js";
import { flushPendingLearning } from "./commands-fanqie.js";
import { skillRootsFor, type SkillDirs } from "./commands-skills.js";
import type { MainServices } from "./ipc/handlers.js";
import { createModelServices } from "./models.js";
import { isMode, ModeRegistry } from "./modes.js";
import type { HostPlatform } from "./platform.js";
import { createBackupController } from "./services/backup.js";
import { createConfigService } from "./services/config.js";
import { createDiagnostics, toDiagnosticFields } from "./services/diagnostics.js";
import { createStorageHealth } from "./services/storage-health.js";
import { createWorkspaceService } from "./services/workspace.js";

export interface AppRuntimeOptions {
  stateRoot: string;
  builtinSkillsDir(mode: Mode): string;
  backupScriptPath: string;
  host: HostPlatform;
  emit(event: DesktopEvent): void;
  clock?: Clock;
  initialWorkspaceRoot?: string;
}

export interface AppRuntime {
  services: MainServices;
  startupNotice?: DesktopEvent;
  openWorkspace(root: string): Promise<WorkspaceStatus>;
  dispose(): Promise<void>;
}

function focusOf(raw: Record<string, string>): Focus {
  const source = raw.source;
  return {
    ...(raw.chapter ? { chapter: raw.chapter } : {}),
    ...(raw.candidate ? { candidate: raw.candidate } : {}),
    ...(raw.article ? { article: raw.article } : {}),
    ...(source === "chapter" || source === "candidate" || source === "article" || source === "split"
      ? { source }
      : {}),
  };
}

function toChangeScope(raw: string): ChangeScope {
  switch (raw) {
    case "rows":
    case "chapter":
    case "bible":
    case "article":
    case "draft":
    case "library":
    case "skills":
      return raw;
    default:
      return "rows";
  }
}

export async function createAppRuntime(opts: AppRuntimeOptions): Promise<AppRuntime> {
  const clock = opts.clock ?? systemClock;
  await fs.mkdir(opts.stateRoot, { recursive: true });
  const locks = createLockService(clock);
  const diagnostics = createDiagnostics(path.join(opts.stateRoot, "logs"), clock);
  diagnostics.write("start", {
    version: APP_VERSION,
    host: opts.host.kind,
    packaged: opts.host.packaged,
  });

  const config = await createConfigService({
    stateRoot: opts.stateRoot,
    cipher: opts.host.cipher,
  });
  const issue = config.issue();
  if (issue) diagnostics.write("settings_invalid", { code: issue.code, path: issue.path });

  const workspace = createWorkspaceService({ locks, clock });
  const models = createModelServices({
    config,
    clock,
    allowPrivateEndpoints: opts.host.allowPrivateModelEndpoints ?? opts.host.kind !== "web",
  });
  const unbindModels = config.onChange(() => {
    models.rebuild();
    invalidateSkillCache();
  });

  const skillDirs: SkillDirs = {
    builtin: opts.builtinSkillsDir,
    userDir: path.join(opts.stateRoot, "skills"),
    workspaceDir: () => workspace.status().root || undefined,
    extraDirs: () => {
      const dirs = config.settings().skills?.extraDirs ?? [];
      if (opts.host.kind !== "web") return dirs;
      return dirs.filter((d) => {
        try {
          workspace.assertInside(d);
          return true;
        } catch {
          return false;
        }
      });
    },
    disabledIds: () => new Set(config.settings().skills?.disabled ?? []),
  };

  const commands: CommandCtx = {
    host: opts.host,
    models,
    clock,
    locks,
    inside: (target) => workspace.assertInside(target),
    captureWriteLease: () => workspace.captureWriteLease(),
    readonly: () => workspace.status().readonly,
    roots: () => workspace.status().roots,
    skills: skillDirs,
    log: (event, data) => diagnostics.write(event, toDiagnosticFields(data)),
  };

  const createToolHost = (target: Target): ToolHost => ({
    navigate(focus) {
      opts.emit({ kind: "navigate", target, focus: focusOf(focus) });
    },
    stageArtifact(artifact) {
      const scope: ChangeScope =
        artifact.kind === "candidate" ? "chapter" : artifact.kind === "plan" ? "rows" : "article";
      opts.emit({
        kind: "workspace.changed",
        target,
        revision: `stage:${artifact.id}:${clock.now()}`,
        scope,
      });
    },
    suggestPatch(patch) {
      opts.emit({ kind: "assistant.patch", target, patch });
    },
    spawnSubagent() {
      return Promise.reject(new AppError("gate.denied", "子代理需在会话执行上下文中发起"));
    },
    notifyWorkspaceChanged(scope) {
      opts.emit({
        kind: "workspace.changed",
        target,
        revision: `agent:${clock.now()}`,
        scope: toChangeScope(scope),
      });
    },
  });

  const stateDbPath = path.join(opts.stateRoot, "state.sqlite");
  const sessions = createSessionManager<Target>({
    clock,
    store: createConversationStore<Target>(
      path.join(opts.stateRoot, "sessions"),
      clock,
      stateDbPath,
      {
        isSupportedMode: isMode,
      },
    ),
    limiter: () => models.limiter(),
    port: () => models.port(),
    bindingForTier: (tier, path) => models.bindingForTier(tier, path),
    modeSpec: (mode) => ModeRegistry.get(mode),
    skillRoots: (mode) => {
      if (!isMode(mode)) {
        throw new AppError("input.invalid", `不支持的写作模式：${mode}`, { mode });
      }
      return skillRootsFor(skillDirs, mode);
    },
    toolCtx: (target) => {
      if (!isMode(target.mode)) {
        throw new AppError("input.invalid", `不支持的写作模式：${target.mode}`, {
          mode: target.mode,
        });
      }
      const typedTarget: Target = {
        mode: target.mode,
        path: target.path,
        ...(target.subId !== undefined ? { subId: target.subId } : {}),
      };
      return {
        workspaceRoot: workspace.status().root,
        withWriteLease: workspace.captureWriteLease(),
        readonly: workspace.status().readonly,
        skillRoots: skillRootsFor(skillDirs, typedTarget.mode),
        libraryRoot: workspace.status().roots.library,
        collaborationMode: config.settings().engine.collaborationMode ?? "standard",
        lock: locks,
        clock,
        host: createToolHost(typedTarget),
      };
    },
    context: () => config.settings().context,
    preferences: () => config.settings().assistant.preferences,
    readonly: () => workspace.status().readonly,
    collaborationMode: () => config.settings().engine.collaborationMode ?? "standard",
    emit: opts.emit,
    onBusyChange: () => opts.emit({ kind: "running", rows: sessions.running() }),
  });

  const storage = createStorageHealth({
    locks,
    clock,
    workspace: () => workspace.status(),
  });

  const workspaceSerial = createSerialRunner();
  const backup = createBackupController({
    stateDbPath,
    getRoot: () => workspace.status().root,
    backupScriptPath: opts.backupScriptPath,
    host: opts.host,
    clock,
    onDone: () => diagnostics.write("backup_done", {}),
  });

  async function openWorkspace(root: string): Promise<WorkspaceStatus> {
    return workspaceSerial("workspace-open", async () => {
      await sessions.dispose();
      closeAllIndexDbs();
      const status = await workspace.open(root);
      if (config.issue()?.path !== "$settings" && config.settings().workspaceRoot !== status.root) {
        await config.setWorkspaceRoot(status.root);
      }
      await config.pruneModelPolicies().catch(() => undefined);
      opts.emit({ kind: "workspace.status", status });
      if (status.readonly) {
        opts.emit({
          kind: "notice",
          code: "storage.locked",
          data: { readonly: true, ...(status.owner ? { owner: status.owner } : {}) },
        });
      }
      return status;
    });
  }

  const updates = (action: UpdateAction): Promise<UpdateStatus> | UpdateStatus => {
    if (opts.host.updater) return opts.host.updater.handle(action);
    return {
      state: "unavailable",
      version: APP_VERSION,
      reason: opts.host.packaged ? "disabled" : "unpacked",
    };
  };

  const initialRoot = opts.initialWorkspaceRoot ?? config.settings().workspaceRoot?.trim();
  let startupNotice: DesktopEvent | undefined;
  if (initialRoot) {
    try {
      const status = await openWorkspace(initialRoot);
      if (status.readonly) {
        startupNotice = {
          kind: "notice",
          code: "storage.locked",
          data: { readonly: true, ...(status.owner ? { owner: status.owner } : {}) },
        };
      }
    } catch (err) {
      const appErr = classify(err);
      diagnostics.write("workspace_open_failed", { code: appErr.code });
      startupNotice = { kind: "notice", code: appErr.code, message: appErr.message };
    }
  }

  const services: MainServices = {
    version: APP_VERSION,
    stateRoot: opts.stateRoot,
    clock,
    host: opts.host,
    emit: opts.emit,
    config,
    workspace,
    openWorkspace,
    sessions,
    models,
    storage,
    commands,
    backup,
    async diagnostics(file) {
      const settings = config.publicSettings();
      await diagnostics.export(file, {
        version: APP_VERSION,
        platform: opts.host.platform,
        arch: process.arch,
        ...(opts.host.electronVersion ? { electron: opts.host.electronVersion } : {}),
        workspace: {
          configured: workspace.status().configured,
          readonly: workspace.status().readonly,
        },
        models: {
          connections: settings.models.connections.map((c) => ({
            provider: c.provider,
            api: c.api,
            configured: c.configured,
          })),
          roles: Object.entries(settings.models.roles)
            .filter(([, binding]) => binding !== undefined)
            .map(([role]) => role),
        },
        engine: settings.engine,
      });
    },
    reportDiagnostic(entry) {
      diagnostics.write("renderer_error", {
        source: entry.source,
        ...(entry.name ? { name: entry.name } : {}),
        message: entry.message,
        ...(entry.stack ? { stack: entry.stack } : {}),
      });
    },
    updates,
    async learning(target: Target) {
      if (target.mode !== "fanqie")
        throw new AppError("input.invalid", "个人规则学习只用于番茄作品", { mode: target.mode });
      const work = workspace.assertInside(target.path);
      const state = await createLearningStore(locks).read(work);
      const bible = await fanqie.readBible(work, locks);
      return {
        patterns: state.patterns.map((p) => ({
          signature: p.signature,
          kind: p.kind,
          condition: p.condition,
          change: p.change,
          count: p.count,
          promoted: p.promoted,
          examples: p.examples,
        })),
        rules: bible.style.rules,
      };
    },
  };

  async function dispose(): Promise<void> {
    const steps: Array<[string, () => Promise<void> | void]> = [
      ["config", () => unbindModels()],
      ["backup", () => backup.cancel()],
      ["learning", () => flushPendingLearning()],
      ["sessions", () => sessions.dispose()],
      ["workspace", () => workspace.release()],
      ["index-db", () => closeAllIndexDbs()],
    ];
    for (const [step, run] of steps) {
      try {
        await run();
      } catch (error) {
        diagnostics.write("quit_cleanup_failed", { step, code: classify(error).code });
      }
    }
  }

  return { services, startupNotice, openWorkspace, dispose };
}
