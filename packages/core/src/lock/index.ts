export { acquireLease, type Lease } from "./lease.js";
export { createSerialRunner } from "./serial.js";
export {
  clearStaleLock,
  inspectStaleLocks,
  withWriteLock,
  type AuthorConfirmation,
  type ResourceKey,
  type StaleLock,
} from "./write-lock.js";
export { createLockService, defaultLockService, type LockService } from "./service.js";
