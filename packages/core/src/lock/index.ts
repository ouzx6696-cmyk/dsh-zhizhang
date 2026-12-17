export { acquireLease, type Lease } from "./lease.js";
export { createSerialRunner } from "./serial.js";
export {
  clearStaleLock,
  inspectStaleLocks,
  withWriteLock,
  WORKSPACE_LOCK_KIND,
  type AuthorConfirmation,
  type ResourceKey,
  type ResourceKind,
  type StaleLock,
} from "./write-lock.js";
export { createLockService, defaultLockService, type LockService } from "./service.js";
