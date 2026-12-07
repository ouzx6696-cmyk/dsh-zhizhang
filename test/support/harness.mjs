import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createConversationStore, createSessionManager } from "@zhizhang/agent";
import { AppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { createConcurrencyLimiter } from "@zhizhang/core/model";
import { createAppRuntime } from "../../apps/desktop/src/main/app-runtime.js";
import { createFakeClock } from "./clock.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const plainCipher = {
  available: () => true,
  encrypt: (value) => value,
  decrypt: (value) => value,
};

export function createSimpleModeSpec(extraTools = [], options = {}) {
  return {
    mode: options.mode ?? "fanqie",
    systemRules: options.systemRules ?? ["遵循番茄长篇创作规范。"],
    tools: () => extraTools,
    subagents: () => ({
      drafter: {
        kind: "drafter",
        title: "起稿专家",
        tier: "primary",
        systemPrompt: "你是番茄起稿专家，直接输出正文。",
        allowedTools: [],
        maxRounds: 4,
      },
      reviewer: {
        kind: "reviewer",
        title: "审稿专家",
        tier: "primary",
        systemPrompt: "你是审稿专家，给出可执行修订清单。",
        allowedTools: [],
        maxRounds: 4,
      },
      ...(options.subagents ?? {}),
    }),
    buildWorkAnchor: async () => options.anchor ?? "【作品静态锚点】测试长篇 · 悬疑快爽",
    ...(options.delta ? { buildDeltaSnapshot: options.delta } : {}),
  };
}

export function createFakeAgentPort(handlerOrTurns) {
  let idx = 0;
  return {
    async turn(req, signal, on) {
      if (typeof handlerOrTurns === "function") {
        return handlerOrTurns(req, signal, on, idx++);
      }
      const next = Array.isArray(handlerOrTurns)
        ? (handlerOrTurns[Math.min(idx++, handlerOrTurns.length - 1)] ?? { text: "ok" })
        : (handlerOrTurns ?? { text: "ok" });
      if (next.delta) on?.({ type: "text_delta", delta: next.delta });
      return {
        text: next.text ?? "",
        toolCalls: next.toolCalls ?? [],
        usage: next.usage ?? { input: 10, cachedInput: 0, output: 10 },
        cost: next.cost ?? 0,
        ...(next.stopReason ? { stopReason: next.stopReason } : {}),
        ...(next.errorMessage ? { errorMessage: next.errorMessage } : {}),
      };
    },
  };
}

export function createTestCommandContext(base, options = {}) {
  const clock = options.clock ?? createFakeClock();
  const root = options.root ?? base;
  const roots = options.roots ?? {
    fanqie: path.join(root, "长篇"),
    toutiao: path.join(root, "头条"),
    library: path.join(root, "拆书库"),
  };
  return {
    clock,
    locks: options.locks ?? createLockService(clock),
    inside(target) {
      const resolved = path.resolve(target);
      const rel = path.relative(root, resolved);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new AppError("input.invalid", "outside", { path: resolved });
      }
      return resolved;
    },
    roots: () => roots,
    skills: {
      builtin: (mode) => path.join(REPO_ROOT, "packages", mode, "skills"),
      userDir: options.userDir ?? path.join(base, "state", "skills"),
      ...(options.extraDirs ? { extraDirs: options.extraDirs } : {}),
    },
  };
}

export function createTestToolContext(base, overrides = {}) {
  const clock = overrides.clock ?? createFakeClock();
  return {
    workspaceRoot: base,
    readonly: false,
    sessionId: "conv-test",
    lock: overrides.lock ?? createLockService(clock),
    clock,
    skillRoots: { builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") },
    host: {
      navigate: () => {},
      suggestPatch: () => {},
      stageArtifact: () => {},
      notifyWorkspaceChanged: () => {},
      spawnSubagent: async () => {
        throw new Error("unused");
      },
      ...(overrides.host ?? {}),
    },
    ...overrides,
  };
}

export function createTestSessionManager(dir, options = {}) {
  const clock = options.clock ?? createFakeClock(1_700_000_000_000);
  const store = options.store ?? createConversationStore(dir, clock);
  const limiter =
    options.limiter ?? createConcurrencyLimiter({ globalConcurrency: 4, perRunConcurrency: 4 });
  const events = options.events ?? [];
  const defaultPort = createFakeAgentPort(options.turns);
  const modeSpecVal =
    typeof options.modeSpec === "function"
      ? options.modeSpec
      : () => options.modeSpec ?? createSimpleModeSpec(options.tools ?? []);

  const manager = createSessionManager({
    clock,
    store,
    limiter: () => limiter,
    port: options.port ?? (() => defaultPort),
    bindingForTier:
      options.bindingForTier ??
      (() => ({
        connection: "conn-1",
        model: "claude-sonnet",
        contextWindow: 128_000,
        maxTokens: 4096,
        cacheRetention: "long",
      })),
    modeSpec: modeSpecVal,
    skillRoots:
      options.skillRoots ??
      (() => ({ builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") })),
    toolCtx:
      options.toolCtx ??
      (() => ({
        workspaceRoot: dir,
        readonly: false,
        skillRoots: { builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") },
        host: {
          navigate: () => {},
          stageArtifact: () => {},
          suggestPatch: () => {},
          spawnSubagent: async () => {
            throw new Error("unused");
          },
        },
      })),
    context:
      options.context ??
      (() => ({ enabled: false, triggerPercent: 85, budget: 0, keepRecentTokens: 10 })),
    preferences: options.preferences ?? (() => ""),
    readonly: options.readonly ?? (() => false),
    collaborationMode: options.collaborationMode ?? (() => "standard"),
    emit: options.emit ?? ((ev) => events.push(ev)),
  });

  return { manager, store, clock, limiter, events };
}

export async function createTestAppRuntime(base, options = {}) {
  const stateRoot = options.stateRoot ?? path.join(base, "state");
  const wsRoot = options.wsRoot ?? path.join(base, "ws");
  await fs.mkdir(stateRoot, { recursive: true });
  await fs.mkdir(wsRoot, { recursive: true });
  const emitted = [];
  const runtime = await createAppRuntime({
    stateRoot,
    initialWorkspaceRoot: wsRoot,
    backupScriptPath: path.join(REPO_ROOT, "scripts", "backup.mjs"),
    host: {
      kind: "electron",
      packaged: false,
      platform: process.platform,
      cipher: plainCipher,
      pickDirectory: async () => null,
      pickSave: async () => null,
      openTextFile: async () => null,
      copyText: () => {},
      openExternal: async () => {},
      openPath: async () => {},
      runBackup: async () => {},
      ...(options.host ?? {}),
    },
    builtinSkillsDir: (mode) => path.join(REPO_ROOT, "packages", mode, "skills"),
    emit: options.emit ?? ((ev) => emitted.push(ev)),
  });
  return { runtime, stateRoot, wsRoot, emitted };
}

export function createMockSseClient(headers = {}) {
  const writes = [];
  const req = { headers, on: () => req };
  const res = {
    writableEnded: false,
    destroyed: false,
    writableLength: 0,
    ended: false,
    writeHead: () => {},
    write: (chunk) => {
      writes.push(chunk);
      return true;
    },
    end: () => {
      res.ended = true;
      res.writableEnded = true;
    },
    destroy: () => {
      res.destroyed = true;
    },
    on: () => res,
    writes,
  };
  return { req, res, writes };
}
