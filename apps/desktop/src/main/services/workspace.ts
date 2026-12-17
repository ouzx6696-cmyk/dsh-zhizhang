/**
 * 写作文件夹：跨进程租约（获取失败 → 只读模式）、目录骨架与模式根目录。
 * 只读时所有写命令返回 storage.locked（data.readonly=true）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError, isAppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isPathInside,
  normalizePathKey,
  readTextIfExists,
  resolveInside,
} from "@zhizhang/core/fs";
import { WORKSPACE_LOCK_KIND, type Lease, type LockService } from "@zhizhang/core/lock";
import { isRecord } from "@zhizhang/core/schema";
import { FORMAT_VERSION, WORKSPACE_META_DIR } from "@zhizhang/core/paths";
import type { WorkspaceRoots, WorkspaceStatus } from "../../shared/views.js";
import { ModeRegistry } from "../modes.js";

export const MODE_DIRS = {
  fanqie: ModeRegistry.workspaceDirFor("fanqie"),
  toutiao: ModeRegistry.workspaceDirFor("toutiao"),
  library: "拆书库",
} as const;

export function workspaceRoots(root: string): WorkspaceRoots {
  return root
    ? {
        fanqie: path.join(root, MODE_DIRS.fanqie),
        toutiao: path.join(root, MODE_DIRS.toutiao),
        library: path.join(root, MODE_DIRS.library),
      }
    : { fanqie: "", toutiao: "", library: "" };
}

export interface WorkspaceService {
  status(): WorkspaceStatus;
  open(root: string): Promise<WorkspaceStatus>;
  takeOver(owner: string): Promise<WorkspaceStatus>;
  assertWritable(): void;
  captureWriteLease(): WorkspaceService["withWriteLease"];
  withWriteLease<T>(task: () => Promise<T>): Promise<T>;
  /** 目标路径必须位于写作文件夹内。 */
  assertInside(target: string): string;
  release(): Promise<void>;
}

export function createWorkspaceService(deps: {
  locks: LockService;
  clock: Clock;
}): WorkspaceService {
  let lease: Lease | undefined;
  let state: WorkspaceStatus = {
    root: "",
    configured: false,
    readonly: false,
    roots: workspaceRoots(""),
  };

  async function ensureLayout(root: string): Promise<void> {
    await Promise.all(
      [WORKSPACE_META_DIR, MODE_DIRS.fanqie, MODE_DIRS.toutiao, MODE_DIRS.library].map((dir) =>
        fs.mkdir(path.join(root, dir), { recursive: true }),
      ),
    );
    const rootFile = path.join(root, WORKSPACE_META_DIR, "root.json");
    const existing = await readTextIfExists(rootFile);
    if (existing === undefined) {
      await atomicWrite(
        rootFile,
        JSON.stringify(
          {
            format: FORMAT_VERSION,
            id: `ws-${deps.clock.now().toString(36)}`,
            created: deps.clock.iso(),
          },
          null,
          2,
        ),
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(existing);
    } catch {
      parsed = undefined;
    }
    const format = isRecord(parsed) ? parsed.format : undefined;
    if (format !== FORMAT_VERSION) {
      throw new AppError("storage.format_unsupported", `写作文件夹的标记不是 ${FORMAT_VERSION}`, {
        root,
      });
    }
  }

  async function claim(root: string, expectedOwner?: string): Promise<WorkspaceStatus> {
    try {
      lease = await deps.locks.lease(root, expectedOwner);
      state = { root, configured: true, readonly: false, roots: workspaceRoots(root) };
    } catch (err) {
      if (!isAppError(err, "storage.locked")) throw err;
      lease = undefined;
      const owner = typeof err.data?.owner === "string" ? err.data.owner : undefined;
      state = {
        root,
        configured: true,
        readonly: true,
        roots: workspaceRoots(root),
        ...(owner ? { owner } : {}),
      };
    }
    return state;
  }

  return {
    status: () => state,
    async open(input) {
      const root = path.resolve(input);
      if (
        lease &&
        lease.currentOwner() === lease.owner &&
        normalizePathKey(lease.root) === normalizePathKey(root)
      )
        return state;
      const previous = lease;
      const exists = await fs
        .stat(root)
        .then((s) => s.isDirectory())
        .catch(() => false);
      if (!exists) {
        await fs.mkdir(root, { recursive: true });
      }
      const next = await claim(root);
      await previous?.release();
      if (!next.readonly) {
        await ensureLayout(root);
      }
      return next;
    },
    async takeOver(owner) {
      if (!state.readonly || !state.root) {
        throw new AppError("gate.denied", "写作文件夹没有被其他实例占用");
      }
      if (state.owner !== owner) {
        throw new AppError("storage.conflict", "占用者已变化，请刷新后再接管", {
          owner: state.owner ?? "",
        });
      }
      const next = await claim(state.root, owner);
      if (!next.readonly) {
        await ensureLayout(state.root);
      }
      return next;
    },
    captureWriteLease() {
      const expected = lease;
      return async (task) => {
        if (!expected || expected !== lease)
          throw new AppError("storage.locked", "后台任务的工作区租约已失效");
        return this.withWriteLease(task);
      };
    },
    async withWriteLease(task) {
      const expected = lease;
      if (!expected) {
        this.assertWritable();
        throw new AppError("storage.locked", "写作文件夹已关闭");
      }
      // 与接管共用工作区锁。排队期间即使重新打开同一路径，也必须持有原租约。
      return deps.locks.write({ kind: WORKSPACE_LOCK_KIND, path: expected.root }, async () => {
        if (lease !== expected)
          throw new AppError("storage.locked", "工作区已切换，请重新打开稿件");
        this.assertWritable();
        return task();
      });
    },
    assertWritable() {
      if (!state.configured) {
        throw new AppError("input.invalid", "请先选择写作文件夹", { field: "workspaceRoot" });
      }
      if (!state.readonly) {
        const owner = lease?.currentOwner();
        if (!lease || owner !== lease.owner) {
          state = { ...state, readonly: true, owner };
          lease = undefined;
        }
      }
      if (state.readonly) {
        throw new AppError("storage.locked", "写作文件夹已被另一个织章实例打开，当前为只读模式", {
          readonly: true,
          ...(state.owner ? { owner: state.owner } : {}),
        });
      }
    },
    assertInside(target) {
      if (!state.root)
        throw new AppError("input.invalid", "请先选择写作文件夹", { field: "workspaceRoot" });
      const resolved = path.resolve(target);
      if (!isPathInside(state.root, resolved)) {
        throw new AppError("input.invalid", "目标不在写作文件夹内", { path: resolved });
      }
      const rawRel = path.relative(state.root, resolved);
      return rawRel ? resolveInside(state.root, rawRel) : resolved;
    },
    async release() {
      await lease?.release();
      lease = undefined;
    },
  };
}
