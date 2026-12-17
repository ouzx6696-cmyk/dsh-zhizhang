import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Clock } from "../clock.js";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import { atomicWrite, retryFsOp } from "../fs/atomic.js";
import { isPathInsideAnyRootAsync, normalizePathKey } from "../fs/sandbox.js";
import { int, obj, opt, str } from "../schema/parse.js";
import { createSerialRunner } from "./serial.js";

export type ResourceKind = string;

export const WORKSPACE_LOCK_KIND = "workspace" as const;

const RESOURCE_KIND_RE = /^[a-z][a-z0-9-]{0,31}$/;

export interface ResourceKey {
  kind: ResourceKind;
  path: string;
}

function assertValidResourceKind(kind: string): void {
  if (!RESOURCE_KIND_RE.test(kind)) {
    throw new AppError("input.invalid", `非法的写锁资源类别：${kind}`, { kind });
  }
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
  clock?: Clock;
}

export interface AuthorConfirmation {
  confirmedByAuthor: true;
  at: string;
}

interface HeldLockToken {
  active: boolean;
}

const activeLocks = new AsyncLocalStorage<Map<string, HeldLockToken>>();
const inProcessSerial = createSerialRunner();
const activeLockDirs = new Set<string>();
const LOCK_DIR_NAME = ".zhizhang-lock";
const DEFAULT_ORPHAN_GRACE_MS = 15_000;

const LockOwnerSchema = obj(
  {
    owner: opt(str()),
    token: opt(str()),
    pid: int({ min: 1 }),
    host: str({ min: 1 }),
    acquiredAt: opt(str()),
  },
  { strict: false },
);

function normalizeLockKey(kind: ResourceKey["kind"], resolvedPath: string): string {
  return `${kind}:${normalizePathKey(resolvedPath)}`;
}

export function isPidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return typeof err === "object" && err !== null && Reflect.get(err, "code") === "EPERM";
  }
}

async function canonicalPath(target: string): Promise<string> {
  const rawResolved = path.resolve(target);
  return fs.realpath(rawResolved).catch(async () => {
    const parentReal = await fs
      .realpath(path.dirname(rawResolved))
      .catch(() => path.dirname(rawResolved));
    return path.join(parentReal, path.basename(rawResolved));
  });
}

export async function withWriteLock<T>(
  resource: ResourceKey,
  clock: Clock,
  fn: () => Promise<T>,
  waitMs = 10_000,
): Promise<T> {
  assertValidResourceKind(resource.kind);
  const resolved = await canonicalPath(resource.path);
  const held = activeLocks.getStore() ?? new Map<string, HeldLockToken>();
  const key = normalizeLockKey(resource.kind, resolved);
  if (held.get(key)?.active) return fn();

  return inProcessSerial(key, async () => {
    const parent = path.dirname(resolved);
    const baseName = path.basename(resolved) || "root";
    const lockDir = path.join(parent, `${LOCK_DIR_NAME}-${resource.kind}-${baseName}`);
    const resolvedLockDir = path.resolve(lockDir);
    const ownerFile = path.join(lockDir, "owner.json");
    const deadline = clock.now() + waitMs;
    const retryCodes =
      process.platform === "win32" ? new Set(["EEXIST", "EPERM", "EACCES"]) : new Set(["EEXIST"]);

    while (true) {
      try {
        await fs.mkdir(lockDir);
        break;
      } catch (err) {
        const code = typeof err === "object" && err !== null ? Reflect.get(err, "code") : undefined;
        if (typeof code !== "string" || !retryCodes.has(code)) throw classify(err);
        if (clock.now() >= deadline) {
          throw new AppError("storage.locked", "另一处正在写入该资源，请稍后重试", {
            resource: key,
            lockDir,
          });
        }
        await clock.sleep(50);
      }
    }

    const token = randomUUID();
    const lockKeyDir = normalizePathKey(resolvedLockDir);
    const leaseToken: HeldLockToken = { active: true };
    let ownerWritten = false;
    activeLockDirs.add(lockKeyDir);
    try {
      await atomicWrite(
        ownerFile,
        JSON.stringify({
          owner: `${os.hostname()}:${process.pid}`,
          token,
          pid: process.pid,
          host: os.hostname(),
          acquiredAt: clock.iso(),
        }),
        { sync: false },
      );
      ownerWritten = true;
      const next = new Map(held);
      next.set(key, leaseToken);
      return await activeLocks.run(next, fn);
    } finally {
      leaseToken.active = false;
      activeLockDirs.delete(lockKeyDir);
      const raw = await fs.readFile(ownerFile, "utf8").catch(() => undefined);
      let ownedBySelf = !ownerWritten && raw === undefined;
      if (raw !== undefined) {
        try {
          const parsed = LockOwnerSchema(JSON.parse(raw), ownerFile);
          ownedBySelf = parsed.token === token;
        } catch {
          ownedBySelf = !ownerWritten;
        }
      }
      if (ownedBySelf) {
        await removeLockWithRetry(lockDir, clock);
      }
    }
  });
}

async function inspectOrphanLock(
  lockDir: string,
  host: string,
  graceMs: number,
  nowMs: number,
): Promise<StaleLock | null> {
  const stat = await fs.stat(lockDir).catch(() => undefined);
  if (!stat) return null;
  if (nowMs - stat.mtimeMs < graceMs) return null;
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
  const nowMs = opts?.clock?.now() ?? Date.now();
  const canonicalRoot = await canonicalPath(root);
  const entries = await fs.readdir(canonicalRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(LOCK_DIR_NAME)) continue;
    const lockDir = path.join(canonicalRoot, entry.name);
    const raw = await fs.readFile(ownerFileLabel(lockDir), "utf8").catch(() => undefined);
    if (!raw) {
      const orphan = await inspectOrphanLock(lockDir, host, graceMs, nowMs);
      if (orphan) results.push(orphan);
      continue;
    }
    try {
      const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(lockDir));
      const samePidLeaked =
        parsed.pid === process.pid &&
        !activeLockDirs.has(normalizePathKey(lockDir)) &&
        ((await fs.stat(lockDir).catch(() => undefined))?.mtimeMs ?? nowMs) <= nowMs - graceMs;
      if (parsed.host === host && (!isPidAlive(parsed.pid) || samePidLeaked)) {
        results.push({
          lockDir,
          owner: parsed.owner ?? `${host}:${parsed.pid}`,
          pid: parsed.pid,
          host: parsed.host,
          acquiredAt: parsed.acquiredAt ?? "",
          ...(samePidLeaked ? { orphan: true } : {}),
        });
      }
    } catch {
      const orphan = await inspectOrphanLock(lockDir, host, graceMs, nowMs);
      if (orphan) results.push(orphan);
    }
  }
  return results;
}

function ownerFileLabel(lockDir: string): string {
  return path.join(lockDir, "owner.json");
}

async function removeLockWithRetry(lockDir: string, clock: Clock): Promise<void> {
  await retryFsOp(() => removeLockDirSafely(lockDir), {
    sleep: (ms) => clock.sleep(ms),
  });
}

async function removeLockDirSafely(lockDir: string): Promise<void> {
  const tombstone = `${lockDir}.clearing.${randomUUID()}`;
  try {
    await fs.rename(lockDir, tombstone);
    await fs.rm(tombstone, { recursive: true, force: true });
  } catch (err) {
    const code = typeof err === "object" && err !== null ? Reflect.get(err, "code") : undefined;
    if (code === "ENOENT") return;
    if (code === "EBUSY" || code === "EPERM" || code === "EACCES") throw err;
    await fs.rm(lockDir, { recursive: true, force: true });
  }
}

export async function clearStaleLock(
  lock: StaleLock,
  confirm: AuthorConfirmation,
  allowedRoots?: readonly string[],
): Promise<void> {
  if (!confirm.confirmedByAuthor) {
    throw new AppError("gate.denied", "清理遗留写锁需要作者确认");
  }
  const resolved = path.resolve(lock.lockDir);
  const name = path.basename(resolved);
  if (!name.startsWith(LOCK_DIR_NAME)) {
    throw new AppError("input.invalid", `非法的写锁目录路径：${lock.lockDir}`);
  }
  const stat = await fs.lstat(resolved).catch(() => undefined);
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new AppError("input.invalid", `禁止清理非写锁目录或符号链接：${lock.lockDir}`);
  }
  const canonicalResolved = await canonicalPath(resolved);
  if (allowedRoots && allowedRoots.length > 0) {
    const insideAny = await isPathInsideAnyRootAsync(canonicalResolved, allowedRoots, {
      canonicalize: canonicalPath,
    });
    if (!insideAny) {
      throw new AppError("input.invalid", `写锁目录超出允许边界：${lock.lockDir}`);
    }
  }

  const host = os.hostname();
  const raw = await fs.readFile(ownerFileLabel(resolved), "utf8").catch(() => undefined);

  if (
    lock.orphan &&
    lock.host === host &&
    lock.pid === process.pid &&
    !activeLockDirs.has(normalizePathKey(canonicalResolved))
  ) {
    if (raw) {
      try {
        const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(resolved));
        const stat = await fs.stat(resolved).catch(() => undefined);
        const ageOk = stat !== undefined && stat.mtimeMs <= Date.now() - DEFAULT_ORPHAN_GRACE_MS;
        if (parsed.host !== host || parsed.pid !== process.pid || !ageOk) {
          throw new AppError("storage.locked", "该锁目录已被活跃进程占用，已中止清理", {
            pid: parsed.pid,
            host: parsed.host,
          });
        }
      } catch (err) {
        if (err instanceof AppError && err.code === "storage.locked") throw err;
      }
    }
    await removeLockDirSafely(resolved);
    return;
  }

  if (lock.orphan && lock.pid === 0 && lock.host === host) {
    if (raw) {
      try {
        const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(resolved));
        if (parsed.host !== host || isPidAlive(parsed.pid)) {
          throw new AppError("storage.locked", "该锁目录已被活跃进程占用，已中止清理", {
            pid: parsed.pid,
            host: parsed.host,
          });
        }
      } catch (err) {
        if (err instanceof AppError && err.code === "storage.locked") throw err;
      }
    }
    await removeLockDirSafely(resolved);
    return;
  }

  if (lock.host !== host || isPidAlive(lock.pid)) {
    throw new AppError("storage.locked", "仅允许清理本机且原进程已停止的写锁", {
      pid: lock.pid,
      host: lock.host,
    });
  }
  if (raw !== undefined) {
    try {
      const parsed = LockOwnerSchema(JSON.parse(raw), ownerFileLabel(resolved));
      if (parsed.host !== host || isPidAlive(parsed.pid) || parsed.pid !== lock.pid) {
        throw new AppError("storage.locked", "该写锁已由新进程重新持有，已中止清理", {
          pid: parsed.pid,
          host: parsed.host,
        });
      }
    } catch (err) {
      if (err instanceof AppError && err.code === "storage.locked") throw err;
    }
  }
  await removeLockDirSafely(resolved);
}
