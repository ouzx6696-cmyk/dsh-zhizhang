import { commands as toutiao } from "@zhizhang/toutiao";
/**
 * 存储健康：遗留写锁（原进程已退出）与未完成的多文件写入意图。
 * 恢复动作只针对本次巡检列出的条目，并且都需要作者在界面上确认后才会发起。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import { isEnoent, isPathInside, mapFiles, normalizePathKey } from "@zhizhang/core/fs";
import { replayIntents } from "@zhizhang/core/journal";
import { WORKSPACE_LOCK_KIND, type LockService } from "@zhizhang/core/lock";
import { commands as fanqie } from "@zhizhang/fanqie";
import type {
  PendingIntentView,
  PendingMergeView,
  RecoverAction,
  StorageHealth,
  WorkspaceStatus,
} from "../../shared/views.js";

// 只有未创建的目录可以视为空；磁盘故障时不能给出“无待恢复项”的结论。
function emptyIfMissing(error: unknown): never[] {
  if (isEnoent(error)) return [];
  throw classify(error);
}

async function childDirs(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(emptyIfMissing);
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => path.join(dir, e.name));
}

async function pendingIntents(resources: readonly string[]): Promise<PendingIntentView[]> {
  const nested = await mapFiles(resources, async (resource) => {
    const dir = path.join(resource, ".journal");
    const list = async (folder: string, conflict: boolean) => {
      const names: string[] = await fs.readdir(folder).catch(emptyIfMissing);
      return names
        .filter((name) => name.endsWith(".json"))
        .map((name) => ({
          dir: folder,
          id: name.slice(0, -5),
          ...(conflict ? { conflict: true } : {}),
        }));
    };
    return [...(await list(dir, false)), ...(await list(path.join(dir, "conflicts"), true))];
  });
  return nested.flat();
}

async function pendingMerges(works: readonly string[]): Promise<PendingMergeView[]> {
  const lists = await mapFiles(works, (work) => fanqie.listPendingMerges(work));
  return lists.flat().map((item) => ({
    workPath: item.workPath,
    backupDir: item.backupDir,
    rollback: item.rollback,
    rollbackError: item.rollbackError,
    rollbackStarted: item.rollbackStarted,
    keptChapterId: item.keptChapterId,
    remainingSteps: item.remainingSteps,
    createdAt: item.createdAt,
  }));
}

export function createStorageHealth(deps: {
  locks: LockService;
  clock: Clock;
  workspace(): WorkspaceStatus;
}) {
  async function inspect(): Promise<StorageHealth> {
    const status = deps.workspace();
    const lockRoots = status.root ? [status.root, status.roots.fanqie, status.roots.toutiao] : [];
    const inspectParentLease = async () => {
      if (!status.root) return [];
      const resolvedRoot = path.resolve(status.root);
      const parentDir = path.dirname(resolvedRoot);
      const leaseLockName = `.zhizhang-lock-${WORKSPACE_LOCK_KIND}-${path.basename(resolvedRoot)}`;
      if (!parentDir || parentDir === resolvedRoot) return [];
      const found = await deps.locks.inspectStale(parentDir);
      return found.filter((lock) => path.basename(lock.lockDir) === leaseLockName);
    };
    const [works, articles] = status.root
      ? await Promise.all([childDirs(status.roots.fanqie), childDirs(status.roots.toutiao)])
      : [[], []];
    const [innerLocksNested, parentLeaseLocks, intents, merges] = await Promise.all([
      Promise.all(lockRoots.map((dir) => deps.locks.inspectStale(dir))),
      inspectParentLease(),
      pendingIntents(status.root ? [...works, ...articles, status.roots.library] : []),
      pendingMerges(works),
    ]);
    return {
      root: status.root,
      readonly: status.readonly,
      staleLocks: [...parentLeaseLocks, ...innerLocksNested.flat()],
      pendingIntents: intents,
      pendingMerges: merges,
    };
  }

  return {
    inspect,
    async recover(action: RecoverAction): Promise<StorageHealth> {
      const health = await inspect();
      if (health.readonly) {
        throw new AppError("storage.locked", "只读模式下不能执行恢复", { readonly: true });
      }
      if (action.kind === "clear-lock") {
        const targetLockKey = normalizePathKey(
          await fs.realpath(action.lockDir).catch(() => path.resolve(action.lockDir)),
        );
        const lock = health.staleLocks.find((l) => normalizePathKey(l.lockDir) === targetLockKey);
        if (!lock)
          throw new AppError("input.not_found", "该写锁已不是遗留锁", { lockDir: action.lockDir });
        const status = deps.workspace();
        const resolvedRoot = path.resolve(status.root);
        const allowedRoots = [
          resolvedRoot,
          status.roots.fanqie,
          status.roots.toutiao,
          path.dirname(resolvedRoot),
        ].filter(Boolean);
        await deps.locks.clearStale(
          lock,
          { confirmedByAuthor: true, at: deps.clock.iso() },
          allowedRoots,
        );
      } else if (action.kind === "resume-merge" || action.kind === "rollback-merge") {
        const targetWorkKey = normalizePathKey(path.resolve(action.workPath));
        const targetBackupKey = normalizePathKey(path.resolve(action.backupDir));
        const hit = (health.pendingMerges ?? []).find(
          (m) =>
            normalizePathKey(path.resolve(m.workPath)) === targetWorkKey &&
            normalizePathKey(path.resolve(m.backupDir)) === targetBackupKey,
        );
        if (!hit) {
          throw new AppError("input.not_found", "没有待收尾的合章记录", {
            backupDir: action.backupDir,
          });
        }
        if (action.kind === "resume-merge") {
          await fanqie.resumePendingMerge(hit.workPath, hit.backupDir, deps.locks, deps.clock);
        } else {
          await fanqie.rollbackPendingMerge(
            hit.workPath,
            hit.backupDir,
            deps.locks,
            action.revision,
          );
        }
      } else {
        const targetIntentKey = normalizePathKey(path.resolve(action.dir));
        const intentHit = health.pendingIntents.find(
          (i) => normalizePathKey(path.resolve(i.dir)) === targetIntentKey,
        );
        if (!intentHit || intentHit.conflict) {
          throw new AppError("input.not_found", "没有待恢复的写入意图", { dir: action.dir });
        }
        const status = deps.workspace();
        const resourceRoot = path.dirname(path.resolve(intentHit.dir));
        const resourceKey = normalizePathKey(resourceRoot);
        const resourceKind =
          resourceKey === normalizePathKey(status.roots.library)
            ? "library"
            : isPathInside(status.roots.toutiao, resourceRoot, { strict: true })
              ? "article"
              : "work";
        const result =
          resourceKind === "article"
            ? await toutiao.recoverArticleWrites(resourceRoot, deps.locks)
            : resourceKind === "work"
              ? await fanqie.replayProtectedWorkIntents(resourceRoot, deps.locks)
              : await replayIntents(intentHit.dir, {
                  allowedRoots: [resourceRoot],
                  lock: deps.locks,
                  resource: { kind: resourceKind, path: resourceRoot },
                });
        if (result.conflicts.length > 0) {
          throw new AppError("storage.conflict", "部分写入意图与当前文件冲突，未自动恢复", {
            conflicts: result.conflicts,
            resumed: result.resumed,
          });
        }
      }
      return inspect();
    },
  };
}
