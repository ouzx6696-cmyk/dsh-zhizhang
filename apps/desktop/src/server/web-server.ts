/**
 * Web 预览服务器（Node HTTP + SSE）：
 * 复用 apps/desktop 的共享组合根（createAppRuntime）与传输无关 RPC 分发器（createRpcHandlers），
 * 在 0.0.0.0:3000 提供 /api/health、/api/rpc/:channel、/api/events、/api/exports/:file 与静态/开发前端资源。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AppError, classify, serializeError } from "@zhizhang/core/errors";
import { APP_VERSION } from "@zhizhang/core/version";
import type { DesktopEvent } from "../shared/events.js";
import type { Mode } from "../shared/views.js";
import { createAppRuntime } from "../main/app-runtime.js";
import { createRpcHandlers } from "../main/ipc/handlers.js";
import type { HostPlatform } from "../main/platform.js";
import type { SecretCipher } from "../main/services/config.js";
import { createWebAuth, SESSION_COOKIE_NAME, SESSION_TTL_SECONDS } from "./auth.js";
import {
  cleanupExpiredExports,
  isSameOriginRequest,
  readJsonBody,
  runNodeBackup,
  sendJson,
  serveExport,
  serveStatic,
} from "./http-io.js";
import { seedWebPreviewWorkspace } from "./seed.js";
import { createLoginRateLimiter, createSseHub } from "./sse.js";

const noopCipher: SecretCipher = {
  available: () => false,
  encrypt: () => "",
  decrypt: () => "",
};

export interface WebPreviewOptions {
  host?: string;
  port?: number;
  repoRoot?: string;
  stateRoot?: string;
  workspaceRoot?: string;
  staticDir?: string;
  passcode?: string;
  allowPrivateModelEndpoints?: boolean;
  middleware?: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
}

const MAX_SSE_CLIENTS = 32;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function isSecureRequest(req: IncomingMessage): boolean {
  const encrypted = Reflect.get(req.socket, "encrypted") === true;
  if (encrypted) return true;
  if (process.env.ZHIZHANG_TRUST_PROXY === "1") {
    return req.headers["x-forwarded-proto"] === "https";
  }
  return false;
}

export async function startWebPreviewServer(opts: WebPreviewOptions = {}) {
  const host = (opts.host ?? process.env.HOST ?? "127.0.0.1").trim();
  const auth = createWebAuth(opts.passcode);
  if (
    !LOOPBACK_HOSTS.has(host) &&
    !auth.required &&
    process.env.ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN !== "1"
  ) {
    throw new AppError(
      "gate.denied",
      "在非本机地址监听 Web 预览须先配置 ZHIZHANG_WEB_PASSCODE（或显式设置 ZHIZHANG_ALLOW_UNAUTHENTICATED_LAN=1）",
      { host },
    );
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = opts.repoRoot ?? path.resolve(here, "../../../..");
  const cacheRoot = path.join(repoRoot, ".cache", "web-preview");
  const stateRoot = opts.stateRoot ?? path.join(cacheRoot, "state");
  const workspaceRoot = opts.workspaceRoot ?? path.join(cacheRoot, "workspace");
  const exportDir = path.join(stateRoot, "exports");
  const backupDir = path.join(stateRoot, "backups");
  const staticDir = opts.staticDir ?? path.join(repoRoot, "apps", "desktop", "out", "web");
  const loginLimiter = createLoginRateLimiter(LOGIN_WINDOW_MS, LOGIN_MAX_FAILURES);
  const allowPrivateModelEndpoints =
    opts.allowPrivateModelEndpoints ?? process.env.ZHIZHANG_ALLOW_PRIVATE_MODEL_ENDPOINTS === "1";

  const sse = createSseHub(MAX_SSE_CLIENTS);
  const emit = (event: DesktopEvent) => sse.broadcast(event);

  const hostPlatform: HostPlatform = {
    kind: "web",
    packaged: false,
    platform: process.platform,
    cipher: noopCipher,
    exportDir,
    allowPrivateModelEndpoints,
    async pickDirectory(title) {
      if (title.includes("备份")) {
        await fs.mkdir(backupDir, { recursive: true });
        return backupDir;
      }
      return workspaceRoot;
    },
    async pickSave(defaultName, extension) {
      await fs.mkdir(exportDir, { recursive: true });
      const safe = defaultName.replace(/[\\/:*?"<>|]/g, "_") || "export";
      const nonce = crypto.randomBytes(4).toString("hex");
      return path.join(exportDir, `${safe}-${nonce}.${extension}`);
    },
    async openTextFile() {
      return null;
    },
    copyText() {
      // 浏览器端剪贴板由前端处理
    },
    async openExternal() {
      // Web 预览禁止服务端拉起本机浏览器
    },
    async openPath() {
      // Web 预览不打开宿主机文件管理器
    },
    runBackup: runNodeBackup,
  };

  const backupScriptPath = path.join(repoRoot, "scripts", "backup.mjs");

  const runtime = await createAppRuntime({
    stateRoot,
    builtinSkillsDir: (mode: Mode) => path.join(repoRoot, "packages", mode, "skills"),
    backupScriptPath,
    host: hostPlatform,
    emit,
    initialWorkspaceRoot: workspaceRoot,
  });

  await seedWebPreviewWorkspace({
    roots: runtime.services.workspace.status().roots,
    locks: runtime.services.commands.locks,
    clock: runtime.services.clock,
    stateRoot,
  });

  const rpc = createRpcHandlers(runtime.services);

  let maintenanceTick = 0;
  const heartbeat = setInterval(() => {
    sse.heartbeat();
    loginLimiter.sweep(Date.now());
    maintenanceTick += 1;
    if (maintenanceTick % 12 === 0) {
      void cleanupExpiredExports(exportDir, 30 * 60 * 1000).catch(() => undefined);
    }
  }, 25_000);
  heartbeat.unref();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          version: APP_VERSION,
          host: "web",
          workspaceConfigured: runtime.services.workspace.status().configured,
          authRequired: auth.required,
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/auth/status") {
        sendJson(res, 200, {
          required: auth.required,
          authenticated: auth.isAuthorized(req, url),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/auth/logout") {
        if (!isSameOriginRequest(req)) {
          sendJson(res, 403, {
            ok: false,
            error: { code: "gate.denied", message: "拒绝跨源登出请求" },
          });
          return;
        }
        auth.revoke(req);
        sse.pruneUnauthorized();
        const cookie = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${isSecureRequest(req) ? "; Secure" : ""}`;
        sendJson(res, 200, { ok: true }, { "Set-Cookie": cookie });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/auth/login") {
        try {
          if (!isSameOriginRequest(req)) {
            sendJson(res, 403, {
              ok: false,
              error: { code: "gate.denied", message: "拒绝跨源登录请求" },
            });
            return;
          }
          const forwarded =
            process.env.ZHIZHANG_TRUST_PROXY === "1" ? req.headers["x-forwarded-for"] : undefined;
          const forwardedIp =
            typeof forwarded === "string"
              ? forwarded
                  .split(",")
                  .map((part) => part.trim())
                  .filter(Boolean)
                  .at(-1)
              : undefined;
          const ip = forwardedIp || req.socket.remoteAddress || "unknown";
          const now = Date.now();
          if (loginLimiter.isBlocked(ip, now)) {
            sendJson(res, 429, {
              ok: false,
              error: { code: "gate.denied", message: "尝试次数过多，请稍后再试" },
            });
            return;
          }
          const parsed = await readJsonBody(req, 4096);
          const raw =
            typeof parsed === "object" &&
            parsed !== null &&
            typeof Reflect.get(parsed, "passcode") === "string"
              ? String(Reflect.get(parsed, "passcode"))
              : "";
          const token = auth.verifyPasscode(raw);
          if (token === null) {
            loginLimiter.recordFailure(ip, now);
            sendJson(res, 401, {
              ok: false,
              error: { code: "gate.denied", message: "口令不正确" },
            });
            return;
          }
          loginLimiter.clear(ip);
          const cookie = token
            ? `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SECONDS}${isSecureRequest(req) ? "; Secure" : ""}`
            : undefined;
          sendJson(res, 200, { ok: true }, cookie ? { "Set-Cookie": cookie } : undefined);
        } catch (err) {
          const serialized = serializeError(classify(err));
          sendJson(res, 400, {
            ok: false,
            error: { code: serialized.code, message: serialized.message },
          });
        }
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/exports/")) {
        if (!auth.isAuthorized(req, url)) {
          sendJson(res, 401, {
            ok: false,
            error: { code: "gate.denied", message: "需要输入访问口令" },
          });
          return;
        }
        await serveExport(exportDir, url.pathname.slice("/api/exports/".length), res);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/events") {
        if (!auth.isAuthorized(req, url)) {
          sendJson(res, 401, {
            ok: false,
            error: { code: "gate.denied", message: "需要输入访问口令" },
          });
          return;
        }
        if (sse.isFull()) {
          sendJson(res, 503, {
            ok: false,
            error: { code: "gate.denied", message: "事件订阅连接数已达上限" },
          });
          return;
        }
        sse.add(req, res, runtime.startupNotice, () => auth.isAuthorized(req, url));
        return;
      }

      if (req.method === "POST" && url.pathname.startsWith("/api/rpc/")) {
        try {
          if (!isSameOriginRequest(req)) {
            sendJson(res, 403, {
              ok: false,
              error: { code: "gate.denied", message: "拒绝跨源 RPC 请求" },
            });
            return;
          }
          if (!auth.isAuthorized(req, url)) {
            sendJson(res, 401, {
              ok: false,
              error: { code: "gate.denied", message: "需要输入访问口令" },
            });
            return;
          }
          let channel: string;
          try {
            channel = decodeURIComponent(url.pathname.slice("/api/rpc/".length));
          } catch {
            throw new AppError("ipc.invalid_args", "RPC 通道编码无效");
          }
          if (!rpc.has(channel)) {
            throw new AppError("ipc.invalid_args", `未知 RPC 通道：${channel}`, { channel });
          }
          const parsed = await readJsonBody(req);
          const rawArgs =
            typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "args") : undefined;
          const args: unknown[] = Array.isArray(rawArgs) ? rawArgs : [];
          const reply = await rpc.invoke(channel, args);
          sendJson(res, 200, reply);
        } catch (err) {
          const serialized = serializeError(classify(err));
          sendJson(res, 200, {
            ok: false,
            error: {
              code: serialized.code,
              message: serialized.message,
              ...(serialized.data !== undefined ? { data: serialized.data } : {}),
            },
          });
        }
        return;
      }

      if (opts.middleware) {
        opts.middleware(req, res, () => {
          void serveStatic(staticDir, url.pathname, req, res);
        });
        return;
      }
      await serveStatic(staticDir, url.pathname, req, res);
    } catch (err) {
      if (!res.headersSent) {
        const serialized = serializeError(classify(err));
        sendJson(res, 500, {
          ok: false,
          error: { code: serialized.code, message: serialized.message },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  const port = opts.port ?? Number(process.env.PORT ?? 3000);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  async function close(): Promise<void> {
    clearInterval(heartbeat);
    sse.closeAll();
    server.closeIdleConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.dispose();
  }

  return { server, host, port, close, runtime };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  startWebPreviewServer()
    .then(({ host, port, close }) => {
      console.log(`织章 Web 预览已就绪：http://${host}:${port}`);
      let shuttingDown = false;
      const shutdown = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`收到 ${signal}，正在安全关闭织章 Web 预览…`);
        void close()
          .catch((err: unknown) => console.error("关闭 Web 预览时出错：", err))
          .finally(() => process.exit(0));
      };
      process.on("SIGINT", () => shutdown("SIGINT"));
      process.on("SIGTERM", () => shutdown("SIGTERM"));
    })
    .catch((err: unknown) => {
      console.error("织章 Web 预览启动失败：", err);
      process.exit(1);
    });
}
