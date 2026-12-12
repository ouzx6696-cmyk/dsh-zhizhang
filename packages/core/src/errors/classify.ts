import { AppError, isAppError } from "./app-error.js";
import type { ErrorCode } from "./codes.js";

function getProp(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

const ERRNO_MAP: Record<string, ErrorCode> = {
  ENOENT: "input.not_found",
  ENOTDIR: "input.not_found",
  EBUSY: "storage.locked",
  EPERM: "storage.locked",
  EAGAIN: "storage.locked",
  EACCES: "storage.io",
  EIO: "storage.io",
  ENOSPC: "storage.io",
  EROFS: "storage.io",
  ENOTFOUND: "network.proxy",
  ECONNREFUSED: "network.proxy",
  ECONNRESET: "network.proxy",
  ETIMEDOUT: "model.unavailable",
};

const HTTP_STATUS_MAP: Record<number, ErrorCode> = {
  401: "model.auth",
  402: "model.balance",
  403: "model.auth",
  408: "model.unavailable",
  413: "model.context_overflow",
  429: "model.rate_limited",
  500: "model.unavailable",
  502: "model.unavailable",
  503: "model.unavailable",
  504: "model.unavailable",
};

export function classify(err: unknown, hint?: { provider?: boolean }): AppError {
  if (isAppError(err)) return err;

  const rawMsg = getProp(err, "message");
  const msg = typeof rawMsg === "string" ? rawMsg : String(err);

  if (getProp(err, "name") === "AbortError") {
    return new AppError("run.stopped", msg);
  }

  const code = getProp(err, "code");
  const causeCode = getProp(getProp(err, "cause"), "code");
  const errno =
    typeof code === "string" ? code : typeof causeCode === "string" ? causeCode : undefined;
  if (errno && Object.hasOwn(ERRNO_MAP, errno)) {
    return new AppError(ERRNO_MAP[errno], msg, { errno });
  }

  const rawStatus = getProp(err, "status");
  const rawStatusCode = getProp(err, "statusCode");
  const status =
    typeof rawStatus === "number"
      ? rawStatus
      : typeof rawStatusCode === "number"
        ? rawStatusCode
        : undefined;
  if (status !== undefined && Object.hasOwn(HTTP_STATUS_MAP, status)) {
    return new AppError(HTTP_STATUS_MAP[status], msg, { status });
  }

  if (hint?.provider && status !== undefined && status >= 400 && status < 500) {
    return new AppError("input.invalid", msg, { status });
  }
  if (hint?.provider) {
    return new AppError("model.unavailable", msg);
  }

  return new AppError("internal", msg);
}
