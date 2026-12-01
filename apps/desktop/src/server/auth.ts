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

function extractToken(req: IncomingMessage): string {
  const cookieToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
  if (cookieToken) return cookieToken;
  const header = req.headers.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) {
    return header.slice(7).trim();
  }
  return "";
}

export interface WebAuth {
  readonly required: boolean;
  verifyPasscode(candidate: string): string | null;
  isAuthorized(req: IncomingMessage, _url?: URL): boolean;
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
      const token = extractToken(req);
      if (!token) return false;
      const expiresAt = sessions.get(token);
      if (expiresAt === undefined) return false;
      const now = Date.now();
      if (expiresAt <= now) {
        sessions.delete(token);
        return false;
      }
      return true;
    },
    revoke(req: IncomingMessage): void {
      const token = extractToken(req);
      if (token) sessions.delete(token);
    },
  };
}
