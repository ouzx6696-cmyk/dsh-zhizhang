import type { IncomingMessage, ServerResponse } from "node:http";
import type { DesktopEvent } from "../shared/events.js";
import { SECURITY_HEADERS } from "./http-io.js";

const MAX_SSE_BACKLOG_BYTES = 256_000;

export function createSseHub(maxClients: number) {
  const clients = new Set<ServerResponse>();

  const dropClient = (client: ServerResponse) => {
    clients.delete(client);
    if (!client.destroyed) {
      try {
        client.destroy();
      } catch {
        // ignore close errors on slow/dead SSE socket
      }
    }
  };

  const safeWrite = (client: ServerResponse, chunk: string) => {
    if (client.writableEnded || client.destroyed) {
      clients.delete(client);
      return;
    }
    if (client.writableLength > MAX_SSE_BACKLOG_BYTES) {
      dropClient(client);
      return;
    }
    try {
      client.write(chunk);
    } catch {
      clients.delete(client);
    }
  };

  return {
    size: () => clients.size,
    isFull: () => clients.size >= maxClients,
    add(req: IncomingMessage, res: ServerResponse, startupNotice?: DesktopEvent) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      clients.add(res);
      const cleanup = () => clients.delete(res);
      req.on("close", cleanup);
      res.on("close", cleanup);
      res.on("error", cleanup);
      safeWrite(res, ": connected\n\n");
      if (startupNotice) {
        safeWrite(res, `data: ${JSON.stringify(startupNotice)}\n\n`);
      }
    },
    broadcast(event: DesktopEvent) {
      if (clients.size === 0) return;
      const frame = `data: ${JSON.stringify(event)}\n\n`;
      for (const client of clients) {
        safeWrite(client, frame);
      }
    },
    heartbeat() {
      for (const client of clients) {
        safeWrite(client, ": ping\n\n");
      }
    },
    closeAll() {
      for (const client of clients) {
        try {
          client.end();
        } catch {
          // ignore close errors
        }
      }
      clients.clear();
    },
  };
}

export function createLoginRateLimiter(windowMs: number, maxFailures: number) {
  const failures = new Map<string, { count: number; resetAt: number }>();

  return {
    isBlocked(ip: string, now = Date.now()): boolean {
      const record = failures.get(ip);
      return Boolean(record && record.resetAt > now && record.count >= maxFailures);
    },
    recordFailure(ip: string, now = Date.now()): void {
      const prev = failures.get(ip);
      const active = Boolean(prev && prev.resetAt > now);
      failures.set(ip, {
        count: active && prev ? prev.count + 1 : 1,
        resetAt: active && prev ? prev.resetAt : now + windowMs,
      });
    },
    clear(ip: string): void {
      failures.delete(ip);
    },
    sweep(now = Date.now()): number {
      let removed = 0;
      for (const [ip, record] of failures) {
        if (record.resetAt <= now) {
          failures.delete(ip);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
