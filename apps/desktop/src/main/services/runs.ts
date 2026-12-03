/**
 * 流水线运行记录落盘：<状态目录>/runs/<目标哈希>/<run-id>.json（RunRecord + 失败原因）。
 * 重启后据此列出历史，并把仍处于 running 的记录识别为中断。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { AppError, classify, isErrorCode, type ErrorCode } from "@zhizhang/core/errors";
import { atomicWrite, normalizePathKey, readTextIfExists, shortHash } from "@zhizhang/core/fs";
import {
  deleteRunMeta,
  syncAllRunsAndFindRunning,
  syncRunsInDir,
  upsertRunMeta,
  type IndexedRunMeta,
} from "@zhizhang/core/index-db";
import { createSerialRunner } from "@zhizhang/core/lock";
import { isReadableFormat } from "@zhizhang/core/paths";
import type { RunRecord } from "@zhizhang/core/pipeline";
import { isRecord } from "@zhizhang/core/schema";
import type { RunDetail, RunSummary, Target } from "../../shared/views.js";
import { isMode } from "../modes.js";

export interface RunStore {
  save(detail: RunDetail): Promise<void>;
  get(target: Target, runId: string): Promise<RunDetail | undefined>;
  list(target: Target): Promise<RunDetail[]>;
  listSummaries?(target: Target): Promise<RunSummary[]>;
  listRunning?(): Promise<RunDetail[]>;
  listPaused?(): Promise<RunDetail[]>;
  listAllSummaries?(): Promise<RunSummary[]>;
  listAll(): Promise<RunDetail[]>;
}

const RUN_STATES = new Set([
  "running",
  "paused",
  "failed",
  "awaiting-author",
  "applied",
  "discarded",
  "cancelled",
]);

function isRunDetail(data: unknown): data is RunDetail {
  return (
    isRecord(data) &&
    isReadableFormat(data.format) &&
    typeof data.id === "string" &&
    typeof data.kind === "string" &&
    typeof data.state === "string" &&
    RUN_STATES.has(data.state) &&
    isRecord(data.target) &&
    Array.isArray(data.steps) &&
    Array.isArray(data.stateHistory)
  );
}

function parseRun(raw: string, file: string): RunDetail {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AppError("storage.format_unsupported", `运行记录无法解析：${file}`, { file });
  }
  if (!isRunDetail(data)) {
    throw new AppError("storage.format_unsupported", `不支持的运行记录格式：${file}`, { file });
  }
  return data;
}
export function targetOfRun(record: RunRecord): Target {
  const mode = isMode(record.target.mode) ? record.target.mode : "fanqie";
  return {
    mode,
    path: record.target.path,
    ...(record.target.subId ? { subId: record.target.subId } : {}),
  };
}

export function summarizeRun(detail: RunDetail): RunSummary {
  const last = detail.stateHistory[detail.stateHistory.length - 1];
  const chapterId =
    isRecord(detail.request) && typeof detail.request.chapterId === "string"
      ? detail.request.chapterId
      : undefined;
  return {
    id: detail.id,
    kind: detail.kind,
    target: targetOfRun(detail),
    ...(chapterId ? { chapterId } : {}),
    state: detail.state,
    ...(last ? { reason: last.reason } : {}),
    stages: detail.steps.filter((s) => s.status === "done").map((s) => s.id),
    usage: detail.usage,
    ...(detail.error ? { error: detail.error } : {}),
    created: detail.created,
    updated: detail.updated,
  };
}

export function withError(
  record: RunRecord,
  error?: { code: ErrorCode; message: string },
): RunDetail {
  return error ? { ...record, error } : { ...record };
}

const RUN_STATE_MAP: Record<string, RunSummary["state"]> = {
  running: "running",
  paused: "paused",
  failed: "failed",
  "awaiting-author": "awaiting-author",
  applied: "applied",
  discarded: "discarded",
  cancelled: "cancelled",
};

const TERMINAL_STATES = new Set(["applied", "discarded", "cancelled", "failed"]);
const DEFAULT_MAX_TERMINAL_RUNS = 200;

function normalizeErrorCode(raw: string): ErrorCode {
  return isErrorCode(raw) ? raw : "internal";
}

function parseUsageJson(raw: string): RunSummary["usage"] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const n = (key: string) => (typeof parsed[key] === "number" ? parsed[key] : 0);
      const cost = parsed.cost === null ? null : typeof parsed.cost === "number" ? parsed.cost : 0;
      return {
        input: n("input"),
        cachedInput: n("cachedInput"),
        output: n("output"),
        ...(typeof parsed.cacheWrite === "number" ? { cacheWrite: parsed.cacheWrite } : {}),
        cost,
      };
    }
  } catch {
    // ignore malformed usage json in index
  }
  return { input: 0, cachedInput: 0, output: 0, cost: 0 };
}

function parseIndexedError(raw?: string): RunSummary["error"] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed) && typeof parsed.code === "string" && typeof parsed.message === "string") {
      return { code: normalizeErrorCode(parsed.code), message: parsed.message };
    }
  } catch {
    // ignore malformed error json
  }
  return undefined;
}

function toIndexedRunMeta(
  detail: RunDetail,
  targetDir: string,
  filePath: string,
  mtimeMs: number,
  size: number,
): IndexedRunMeta {
  const summary = summarizeRun(detail);
  return {
    id: detail.id,
    targetDir,
    mode: detail.target.mode,
    targetPath: detail.target.path,
    ...(detail.target.subId ? { subId: detail.target.subId } : {}),
    kind: detail.kind,
    state: detail.state,
    ...(summary.chapterId ? { chapterId: summary.chapterId } : {}),
    ...(summary.reason ? { reason: summary.reason } : {}),
    stages: summary.stages,
    usageJson: JSON.stringify(detail.usage),
    ...(detail.error ? { errorJson: JSON.stringify(detail.error) } : {}),
    created: detail.created,
    updated: detail.updated,
    filePath,
    mtimeMs,
    size,
  };
}

function metaToSummary(meta: IndexedRunMeta): RunSummary {
  const state = RUN_STATE_MAP[meta.state] ?? "failed";
  const err = parseIndexedError(meta.errorJson);
  return {
    id: meta.id,
    kind: meta.kind,
    target: {
      mode: isMode(meta.mode) ? meta.mode : "fanqie",
      path: meta.targetPath,
      ...(meta.subId ? { subId: meta.subId } : {}),
    },
    ...(meta.chapterId ? { chapterId: meta.chapterId } : {}),
    state,
    ...(meta.reason ? { reason: meta.reason } : {}),
    stages: meta.stages,
    usage: parseUsageJson(meta.usageJson),
    ...(err ? { error: err } : {}),
    created: meta.created,
    updated: meta.updated,
  };
}

export interface RunStoreOptions {
  maxTerminalRuns?: number;
  stateDbPath?: string;
  onCorrupt?(file: string, err: AppError): void;
}

export function createRunStore(root: string, options: RunStoreOptions = {}): RunStore {
  const maxTerminalRuns = options.maxTerminalRuns ?? DEFAULT_MAX_TERMINAL_RUNS;
  const stateDbPath = options.stateDbPath ?? path.join(path.dirname(root), "state.sqlite");
  const serial = createSerialRunner();
  const dirOf = (target: { mode: string; path: string }) =>
    path.join(root, `${target.mode}-${shortHash(normalizePathKey(target.path))}`);

  async function parseIndexedFile(
    file: string,
    mtimeMs: number,
    size: number,
  ): Promise<IndexedRunMeta | undefined> {
    const raw = await readTextIfExists(file);
    if (raw === undefined) return undefined;
    try {
      const detail = parseRun(raw, file);
      return toIndexedRunMeta(detail, path.dirname(file), file, mtimeMs, size);
    } catch (err) {
      options.onCorrupt?.(file, classify(err));
      return undefined;
    }
  }

  async function readDir(dir: string): Promise<RunDetail[]> {
    const names = (await fs.readdir(dir).catch(() => [])).filter((name) => name.endsWith(".json"));
    const items = await Promise.all(
      names.map(async (name): Promise<RunDetail | undefined> => {
        const file = path.join(dir, name);
        const raw = await readTextIfExists(file);
        if (raw === undefined) return undefined;
        try {
          return parseRun(raw, file);
        } catch (err) {
          options.onCorrupt?.(file, classify(err));
          return undefined;
        }
      }),
    );
    return items
      .filter((item): item is RunDetail => item !== undefined)
      .sort((a, b) => b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
  }

  async function pruneTerminal(dir: string): Promise<void> {
    if (maxTerminalRuns <= 0) return;
    const metas = await syncRunsInDir(stateDbPath, dir, parseIndexedFile).catch(() => undefined);
    if (metas) {
      const terminal = metas.filter((run) => TERMINAL_STATES.has(run.state));
      if (terminal.length <= maxTerminalRuns) return;
      const stale = terminal.slice(maxTerminalRuns);
      await Promise.all(stale.map((run) => fs.unlink(run.filePath).catch(() => undefined)));
      try {
        deleteRunMeta(
          stateDbPath,
          stale.map((run) => run.id),
        );
      } catch {
        // best-effort index cleanup
      }
      return;
    }
    const names = (await fs.readdir(dir).catch(() => [])).filter((name) => name.endsWith(".json"));
    if (names.length <= maxTerminalRuns) return;
    const all = await readDir(dir);
    const terminal = all.filter((run) => TERMINAL_STATES.has(run.state));
    if (terminal.length <= maxTerminalRuns) return;
    const stale = terminal.slice(maxTerminalRuns);
    await Promise.all(
      stale.map((run) => fs.unlink(path.join(dir, `${run.id}.json`)).catch(() => undefined)),
    );
  }

  async function syncAllMetas(): Promise<IndexedRunMeta[]> {
    const dirs = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) =>
      d.isDirectory(),
    );
    const nested = await Promise.all(
      dirs.map((dir) => syncRunsInDir(stateDbPath, path.join(root, dir.name), parseIndexedFile)),
    );
    return nested.flat();
  }

  async function loadDetailsByMetas(metas: readonly IndexedRunMeta[]): Promise<RunDetail[]> {
    const loaded = await Promise.all(
      metas.map(async (meta): Promise<RunDetail | undefined> => {
        const raw = await readTextIfExists(meta.filePath);
        if (raw === undefined) return undefined;
        try {
          return parseRun(raw, meta.filePath);
        } catch (err) {
          options.onCorrupt?.(meta.filePath, classify(err));
          return undefined;
        }
      }),
    );
    return loaded.filter((item): item is RunDetail => item !== undefined);
  }

  return {
    async save(detail) {
      if (!/^[\w.-]+$/.test(detail.id))
        throw new AppError("input.invalid", `运行 id 无效：${detail.id}`);
      const dir = dirOf(detail.target);
      const filePath = path.join(dir, `${detail.id}.json`);
      await serial(dir, async () => {
        await atomicWrite(filePath, JSON.stringify(detail, null, 2));
        const st = await fs.stat(filePath).catch(() => undefined);
        if (st) {
          try {
            upsertRunMeta(
              stateDbPath,
              toIndexedRunMeta(detail, dir, filePath, st.mtimeMs, st.size),
            );
          } catch {
            // best-effort index write
          }
        }
        if (TERMINAL_STATES.has(detail.state)) {
          await pruneTerminal(dir);
        }
      });
    },
    async get(target, runId) {
      if (!/^[\w.-]+$/.test(runId)) throw new AppError("input.invalid", `运行 id 无效：${runId}`);
      const file = path.join(dirOf(target), `${runId}.json`);
      const raw = await readTextIfExists(file);
      return raw === undefined ? undefined : parseRun(raw, file);
    },
    list: (target) => readDir(dirOf(target)),
    async listSummaries(target) {
      const dir = dirOf(target);
      try {
        const metas = await syncRunsInDir(stateDbPath, dir, parseIndexedFile);
        return metas.map(metaToSummary);
      } catch {
        return (await readDir(dir)).map(summarizeRun);
      }
    },
    async listRunning() {
      try {
        return await loadDetailsByMetas(
          await syncAllRunsAndFindRunning(stateDbPath, root, parseIndexedFile),
        );
      } catch {
        return (await this.listAll()).filter((item) => item.state === "running");
      }
    },
    async listPaused() {
      try {
        return await loadDetailsByMetas((await syncAllMetas()).filter((m) => m.state === "paused"));
      } catch {
        return (await this.listAll()).filter((item) => item.state === "paused");
      }
    },
    async listAllSummaries() {
      try {
        return (await syncAllMetas())
          .map(metaToSummary)
          .sort((a, b) => b.updated.localeCompare(a.updated));
      } catch {
        return (await this.listAll())
          .map(summarizeRun)
          .sort((a, b) => b.updated.localeCompare(a.updated));
      }
    },
    async listAll() {
      const dirs = (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((d) =>
        d.isDirectory(),
      );
      const nested = await Promise.all(dirs.map((dir) => readDir(path.join(root, dir.name))));
      return nested.flat();
    },
  };
}
