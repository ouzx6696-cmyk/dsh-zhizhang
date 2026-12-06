import { systemClock, type Clock } from "../clock.js";
import { acquireLease, type Lease } from "./lease.js";
import { createSerialRunner } from "./serial.js";
import {
  clearStaleLock,
  inspectStaleLocks,
  withWriteLock,
  type AuthorConfirmation,
  type InspectStaleLocksOptions,
  type ResourceKey,
  type StaleLock,
} from "./write-lock.js";

export interface LockService {
  lease(root: string, expectedOwner?: string): Promise<Lease>;
  write<T>(resource: ResourceKey, fn: () => Promise<T>, opts?: { wait?: number }): Promise<T>;
  serial<T>(key: string, fn: () => Promise<T>): Promise<T>;
  inspectStale(root: string, opts?: InspectStaleLocksOptions): Promise<StaleLock[]>;
  clearStale(
    lock: StaleLock,
    confirm: AuthorConfirmation,
    allowedRoots?: readonly string[],
  ): Promise<void>;
}

export function createLockService(clock: Clock): LockService {
  const serial = createSerialRunner();
  return {
    lease: (root, expectedOwner) => acquireLease(root, clock, expectedOwner),
    write: (resource, fn, opts) => withWriteLock(resource, clock, fn, opts?.wait),
    serial,
    inspectStale: inspectStaleLocks,
    clearStale: clearStaleLock,
  };
}

/** 进程级默认锁服务单例：保证所有未显式注入锁服务的调用共享同一进程内串行队列。 */
export const defaultLockService: LockService = createLockService(systemClock);
