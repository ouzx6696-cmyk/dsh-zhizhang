import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Clock } from "../clock.js";
import { AppError } from "../errors/app-error.js";
import { atomicWrite } from "../fs/atomic.js";
import { int, obj, opt, str } from "../schema/parse.js";

export interface ResourceKey {
  kind: "work" | "article" | "library" | "ledger";
  path: string;
}

export interface StaleLock {
  lockDir: string;
  owner: string;
  pid: number;
  host: string;
  acquiredAt: string;
  orphan?: boolean;
}

export interface InspectStaleLocksOptions {
  orphanGraceMs?: number;
}

export interface AuthorConfirmation {
  confirmedByAuthor: true;
  at: string;
}

const activeLocks = new AsyncLocalStorage<Set<string>>();
const LOCK_DIR_NAME = ".zhizhang-lock";
const DEFAULT_ORPHAN_GRACE_MS = 15_000;

const LockOwnerSchema = obj(
  {
    owner: opt(str()),
    pid: int({ min: 1 }),
    host: str({ min: 1 }),
    acquiredAt: opt(str()),
  },
  { strict: false },
);

export function isPidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return typeof err === "object" && err !== null && Reflect.get(err, "code") === "EPERM";
  }
}

export async function withWriteLock<T>(
  resource: ResourceKey,
  clock: Clock,
  fn: () => Promise<T>,
  waitMs = 10_000,
): Promise<T> {
  const held = activeLocks.getStore() ?? new Set<string>();
  const key = `${resource.kind}:${path.resolve(resource.path)}`;
  if (held.has(key)) return fn();

  const lockDir = path.join(
    path.dirname(path.resolve(resource.path)),
    `${LOCK_DIR_NAME}-${resource.kind}-${path.basename(resource.path)}`,
  );
  const ownerFile = path.join(lockDir, "owner.json");
  const deadline = clock.now() + waitMs;

  while (true) {
    try {
      await fs.mkdir(lockDir);
      break;
    } catch (err) {
      const code = typeof err === "object" && err !== null ? Reflect.get(err, "code") : undefined;
      if (code !== "EEXIST") throw err;
      if (clock.now() >= deadline) {
        throw new AppError("storage.locked", "另一处正在写入该资源，请稍后重试", {
          resource: key,
          lockDir,
        });
      }
      await clock.sleep(50);
    }
  }

  try {
    await atomicWrite(
      ownerFile,
      JSON.stringify({
        owner: `${os.hostname()}:${process.pid}`,
        pid: process.pid,
        host: os.hostname(),
        acquiredAt: clock.iso(),
      }),
    );
    const next = new Set(held);
    next.add(key);
    return await activeLocks.run(next, fn);
  } finally {
    await fs.rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function inspectOrphanLock(
  lockDir: string,
  host: string,
  graceMs: number,
): Promise<StaleLock | null> {
  const stat = await fs.stat(lockDir).catch(() => undefined);
  if (!stat) return null;
  if (Date.now() - stat.mtimeMs < graceMs) return null;
  return {
    lockDir,
    owner: "orphan",
    pid: 0,
    host,
    acquiredAt: new Date(stat.mtimeMs).toISOString(),
    orphan: true,
  };
}

export async function inspectStaleLocks(
  root: string,
  opts?: InspectStaleLocksOptions,
): Promise<StaleLock[]> {
  const results: StaleLock[] = [];
  const host = os.hostname();
  const graceMs = opts?.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS;
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(LOCK_DIR_NAME)) continue;
    const lockDir = path.join(root, entry.name);
    const raw = await fs.readFile(ownerFileLabel(lockDir), "utf8").catch(() => undefined);
    if (!raw) {
      const orphan = await inspectOrphanLock(lockDir, host, graceMs);
      if (orphan) results.push(orphan);
      continue;
    }
    try {
      const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(lockDir));
      if (parsed.host === host && !isPidAlive(parsed.pid)) {
        results.push({
          lockDir,
          owner: parsed.owner ?? `${host}:${parsed.pid}`,
          pid: parsed.pid,
          host: parsed.host,
          acquiredAt: parsed.acquiredAt ?? "",
        });
      }
    } catch {
      const orphan = await inspectOrphanLock(lockDir, host, graceMs);
      if (orphan) results.push(orphan);
    }
  }
  return results;
}

function ownerFileLabel(lockDir: string): string {
  return path.join(lockDir, "owner.json");
}

export async function clearStaleLock(lock: StaleLock, confirm: AuthorConfirmation): Promise<void> {
  if (!confirm.confirmedByAuthor) {
    throw new AppError("gate.denied", "清理遗留写锁需要作者确认");
  }
  const host = os.hostname();
  if (lock.orphan && lock.pid === 0 && lock.host === host) {
    const raw = await fs.readFile(ownerFileLabel(lock.lockDir), "utf8").catch(() => undefined);
    if (raw) {
      try {
        const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(lock.lockDir));
        if (parsed.host !== host || isPidAlive(parsed.pid)) {
          throw new AppError("storage.locked", "该锁目录已被活跃进程占用，已中止清理", {
            pid: parsed.pid,
            host: parsed.host,
          });
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
      }
    }
    await fs.rm(lock.lockDir, { recursive: true, force: true });
    return;
  }
  if (lock.host !== host || isPidAlive(lock.pid)) {
    throw new AppError("storage.locked", "仅允许清理本机且原进程已停止的写锁", {
      pid: lock.pid,
      host: lock.host,
    });
  }
  await fs.rm(lock.lockDir, { recursive: true, force: true });
}
