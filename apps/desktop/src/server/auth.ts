/**
 * Web 预览可选口令鉴权：
 * - 监听非本机地址时默认强制口令（除非显式设置 ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN=1）；
 * - 校验通过后签发内存会话令牌，优先通过 HttpOnly; SameSite=Strict Cookie 传递，兼容 Bearer 请求头。
 */
import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";

export const SESSION_COOKIE_NAME = "zhizhang_session";
export const SESSION_TTL_SECONDS = 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;
const MAX_SESSIONS = 64;
const MAX_LOGIN_FAILURE_ENTRIES = 10_000;

function sha256Digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function parseCookie(header: string | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) return part.slice(eq + 1).trim();
  }
  return "";
}

function extractTokens(req: IncomingMessage): string[] {
  const tokens: string[] = [];
  const header = req.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    const bearer = header.slice(7).trim();
    if (bearer) tokens.push(bearer);
  }
  const cookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken && !tokens.includes(cookieToken)) tokens.push(cookieToken);
  return tokens;
}

export interface WebAuth {
  readonly required: boolean;
  verifyPasscode(candidate: string): string | null;
  isAuthorized(req: IncomingMessage, _url?: URL): boolean;
  /** 为长连接（如 SSE）预提取一次凭据并返回 O(1) 授权检查闭包，避免每帧重复解析 Cookie 头。 */
  createRequestGuard(req: IncomingMessage): () => boolean;
  revoke(req: IncomingMessage): void;
}

export function createWebAuth(passcode?: string): WebAuth {
  const secret = (passcode ?? process.env.ZHIZHANG_WEB_PASSCODE ?? "").trim();
  const required = secret.length > 0;
  const expectedDigest = required ? sha256Digest(secret) : Buffer.alloc(0);
  const sessions = new Map<string, number>();

  function prune(now: number): void {
    for (const [token, expiresAt] of sessions) {
      if (expiresAt <= now) sessions.delete(token);
    }
    while (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      sessions.delete(oldest);
    }
  }

  function hasValidToken(tokens: readonly string[]): boolean {
    if (!required) return true;
    if (tokens.length === 0) return false;
    const now = Date.now();
    for (const token of tokens) {
      const expiresAt = sessions.get(token);
      if (expiresAt === undefined) continue;
      if (expiresAt <= now) {
        sessions.delete(token);
        continue;
      }
      return true;
    }
    return false;
  }

  return {
    required,
    verifyPasscode(candidate: string): string | null {
      if (!required) return "";
      if (typeof candidate !== "string" || candidate.length === 0) return null;
      const actualDigest = sha256Digest(candidate);
      if (actualDigest.length !== expectedDigest.length) return null;
      if (!crypto.timingSafeEqual(actualDigest, expectedDigest)) return null;
      const now = Date.now();
      prune(now);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, now + SESSION_TTL_MS);
      return token;
    },
    isAuthorized(req: IncomingMessage, _url?: URL): boolean {
      if (!required) return true;
      return hasValidToken(extractTokens(req));
    },
    createRequestGuard(req: IncomingMessage): () => boolean {
      if (!required) return () => true;
      const tokens = extractTokens(req);
      return () => hasValidToken(tokens);
    },
    revoke(req: IncomingMessage): void {
      for (const token of extractTokens(req)) {
        sessions.delete(token);
      }
    },
  };
}

export function createLoginRateLimiter(windowMs: number, maxFailures: number) {
  const failures = new Map<string, { count: number; resetAt: number }>();

  function sweepExpired(now: number): number {
    let removed = 0;
    for (const [ip, record] of failures) {
      if (record.resetAt <= now) {
        failures.delete(ip);
        removed += 1;
      }
    }
    return removed;
  }

  return {
    isBlocked(ip: string, now = Date.now()): boolean {
      const record = failures.get(ip);
      return Boolean(record && record.resetAt > now && record.count >= maxFailures);
    },
    recordFailure(ip: string, now = Date.now()): void {
      const prev = failures.get(ip);
      const active = Boolean(prev && prev.resetAt > now);
      if (prev) failures.delete(ip);
      else if (failures.size >= MAX_LOGIN_FAILURE_ENTRIES) {
        sweepExpired(now);
        while (failures.size >= MAX_LOGIN_FAILURE_ENTRIES) {
          const oldest = failures.keys().next().value;
          if (oldest === undefined) break;
          failures.delete(oldest);
        }
      }
      failures.set(ip, {
        count: active && prev ? prev.count + 1 : 1,
        resetAt: active && prev ? prev.resetAt : now + windowMs,
      });
    },
    clear(ip: string): void {
      failures.delete(ip);
    },
    sweep(now = Date.now()): number {
      return sweepExpired(now);
    },
  };
}
