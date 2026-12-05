/**
 * Web 预览 HTTP 边界工具：同源校验、JSON 请求体限制、安全响应头、沙箱静态资源与导出下载、备份进程包装。
 */
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { AppError } from "@zhizhang/core/errors";
import { resolveInsideAsync } from "@zhizhang/core/fs";
import { WEB_CONTENT_SECURITY_POLICY } from "../main/csp.js";

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const COMPRESSIBLE_EXTS = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".md"]);
const MIN_GZIP_BYTES = 1024;

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": WEB_CONTENT_SECURITY_POLICY,
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function runNodeBackup(script: string, args: string[], signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new AppError("run.stopped", "备份已取消"));
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const stop = () => child.kill();
    signal.addEventListener("abort", stop, { once: true });
    child.stdout.resume();
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-32768);
    });
    child.once("error", (err) => {
      signal.removeEventListener("abort", stop);
      reject(new AppError("storage.io", err.message));
    });
    child.once("exit", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(new AppError("run.stopped", "备份已取消"));
      else if (code !== 0)
        reject(new AppError("storage.io", stderr.trim() || `备份退出：${code ?? -1}`));
      else resolve();
    });
  });
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

export function normalizeHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1) return "";
    const rest = trimmed.slice(end + 1);
    if (rest !== "" && !/^:\d+$/.test(rest)) return "";
    return trimmed.slice(1, end);
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0 && !trimmed.includes("::")) {
    const maybePort = trimmed.slice(colonIdx + 1);
    if (/^\d+$/.test(maybePort)) return trimmed.slice(0, colonIdx);
  }
  return trimmed;
}

export function isLoopbackHost(raw: string): boolean {
  return LOOPBACK_HOSTNAMES.has(normalizeHostname(raw));
}

export function isAllowedHostHeader(req: IncomingMessage, bindHost: string): boolean {
  const rawHost = req.headers.host;
  if (typeof rawHost !== "string" || !rawHost.trim()) return false;
  const reqHostname = normalizeHostname(rawHost);
  if (!reqHostname) return false;
  if (process.env.ZHIZHANG_TRUST_PROXY === "1") {
    const allowEnv = (process.env.ZHIZHANG_ALLOWED_HOSTS ?? "").trim();
    const forwarded = req.headers["x-forwarded-host"];
    const rightmost =
      typeof forwarded === "string"
        ? forwarded
            .split(",")
            .map((p) => normalizeHostname(p))
            .filter(Boolean)
            .at(-1)
        : undefined;
    const effective = rightmost ?? reqHostname;
    if (!allowEnv) {
      return isLoopbackHost(bindHost) ? LOOPBACK_HOSTNAMES.has(effective) : true;
    }
    const allowSet = new Set(
      allowEnv
        .split(",")
        .map((h) => normalizeHostname(h))
        .filter(Boolean),
    );
    return allowSet.has(effective);
  }
  if (isLoopbackHost(bindHost)) {
    return LOOPBACK_HOSTNAMES.has(reqHostname);
  }
  return true;
}

export function isSecureRequest(req: IncomingMessage): boolean {
  const encrypted = Reflect.get(req.socket, "encrypted") === true;
  if (encrypted) return true;
  if (process.env.ZHIZHANG_TRUST_PROXY === "1") {
    const proto = req.headers["x-forwarded-proto"];
    const rightmost =
      typeof proto === "string"
        ? proto
            .split(",")
            .map((p) => p.trim().toLowerCase())
            .filter(Boolean)
            .at(-1)
        : undefined;
    return rightmost === "https";
  }
  return false;
}

export function resolveClientIp(req: IncomingMessage): string {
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
  return forwardedIp || req.socket.remoteAddress || "unknown";
}

export function isSameOriginRequest(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    const requestedWith = req.headers["x-requested-with"];
    return typeof requestedWith === "string" && requestedWith.trim().toLowerCase() === "zhizhang";
  }
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const allowedHosts = new Set<string>();
  const rawHost = req.headers.host;
  let proxyForwardedHost: string | undefined;
  if (process.env.ZHIZHANG_TRUST_PROXY === "1") {
    const forwarded = req.headers["x-forwarded-host"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      proxyForwardedHost = forwarded
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean)
        .at(-1);
    }
  }
  if (proxyForwardedHost) {
    allowedHosts.add(proxyForwardedHost);
  } else if (typeof rawHost === "string" && rawHost.trim()) {
    allowedHosts.add(rawHost.trim().toLowerCase());
  }
  return allowedHosts.has(originHost);
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<unknown> {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new AppError("ipc.invalid_args", "RPC 请求须使用 application/json");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > maxBytes) {
      throw new AppError("input.invalid", "请求体过大", { maxBytes });
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("ipc.invalid_args", "RPC 请求体不是合法 JSON");
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string | string[]>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

async function sendFileStream(filePath: string, res: ServerResponse): Promise<void> {
  const src = createReadStream(filePath);
  const cleanup = () => {
    if (!src.destroyed) src.destroy();
  };
  res.once("close", cleanup);
  try {
    await pipeline(src, res);
  } catch {
    // 客户端中途断开或响应已销毁
  } finally {
    res.off("close", cleanup);
  }
}

export async function serveStatic(
  staticDir: string,
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const fallbackIndex = path.join(staticDir, "index.html");
  let filePath = fallbackIndex;
  let stat = await fs.stat(filePath).catch(() => undefined);
  try {
    const candidate = await resolveInsideAsync(staticDir, rel);
    const candidateStat = await fs.stat(candidate).catch(() => undefined);
    if (candidateStat?.isFile()) {
      filePath = candidate;
      stat = candidateStat;
    }
  } catch {
    filePath = fallbackIndex;
  }
  if (!stat?.isFile()) {
    res.writeHead(404, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const isHashedAsset =
    filePath !== fallbackIndex &&
    (rel.startsWith("assets/") || /\.[a-f0-9]{8,}\./i.test(path.basename(filePath)));
  const cacheControl = isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache";
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ...SECURITY_HEADERS,
      ETag: etag,
      "Cache-Control": cacheControl,
    });
    res.end();
    return;
  }
  const acceptEncoding = String(req.headers["accept-encoding"] ?? "").toLowerCase();
  const useGzip =
    stat.size >= MIN_GZIP_BYTES && COMPRESSIBLE_EXTS.has(ext) && acceptEncoding.includes("gzip");
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    "Cache-Control": cacheControl,
    ETag: etag,
    ...(useGzip
      ? { "Content-Encoding": "gzip", Vary: "Accept-Encoding" }
      : { "Content-Length": String(stat.size) }),
  });
  if (!useGzip) {
    await sendFileStream(filePath, res);
    return;
  }
  const src = createReadStream(filePath);
  const gzip = createGzip();
  const cleanup = () => {
    if (!src.destroyed) src.destroy();
    if (!gzip.destroyed) gzip.destroy();
  };
  res.once("close", cleanup);
  try {
    await pipeline(src, gzip, res);
  } catch {
    // 客户端断开或流关闭
  } finally {
    res.off("close", cleanup);
  }
}

export async function serveExport(
  exportDir: string,
  rawName: string,
  res: ServerResponse,
): Promise<void> {
  let name: string;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    res.writeHead(400, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  if (!name || name.includes("/") || name.includes("\\")) {
    res.writeHead(400, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad Request");
    return;
  }
  let target: string;
  try {
    target = await resolveInsideAsync(exportDir, name);
  } catch {
    res.writeHead(403, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  const stat = await fs.stat(target).catch(() => undefined);
  if (!stat?.isFile()) {
    res.writeHead(404, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const safeFile = path.basename(target).replace(/["\r\n]/g, "_");
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    "Content-Length": String(stat.size),
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeFile)}`,
    "Cache-Control": "no-store",
  });
  await sendFileStream(target, res);
}

/** 删除过期临时导出文件，避免 Web 预览长期积累导出大文件。 */
export async function cleanupExpiredExports(
  exportDir: string,
  maxAgeMs: number,
  now = Date.now(),
): Promise<void> {
  const names = await fs.readdir(exportDir).catch(() => []);
  const cutoff = now - maxAgeMs;
  for (const name of names) {
    const file = path.join(exportDir, name);
    const stat = await fs.stat(file).catch(() => undefined);
    if (stat?.isFile() && stat.mtimeMs < cutoff) {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }
}
