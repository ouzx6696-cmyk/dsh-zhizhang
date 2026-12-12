import type { IncomingMessage, ServerResponse } from "node:http";
import type { DesktopEvent } from "../shared/events.js";
import { SECURITY_HEADERS } from "./http-io.js";

const MAX_SSE_BACKLOG_BYTES = 256_000;
const MAX_REPLAY_EVENTS = 128;

export function createSseHub(maxClients: number) {
  const clients = new Map<ServerResponse, (() => boolean) | undefined>();
  const ring: Array<{ id: number; frame: string }> = [];
  let seq = 0;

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

  const endClient = (client: ServerResponse) => {
    clients.delete(client);
    try {
      client.end();
    } catch {
      dropClient(client);
    }
  };

  const pruneUnauthorized = () => {
    for (const [client, isAuthorized] of clients) {
      if (isAuthorized && !isAuthorized()) {
        endClient(client);
      }
    }
  };

  const safeWrite = (client: ServerResponse, chunk: string) => {
    if (client.writableEnded || client.destroyed) {
      clients.delete(client);
      return;
    }
    if (client.writableLength + Buffer.byteLength(chunk) > MAX_SSE_BACKLOG_BYTES) {
      dropClient(client);
      return;
    }
    try {
      client.write(chunk);
    } catch {
      clients.delete(client);
    }
  };

  const parseLastEventId = (req: IncomingMessage): number | null => {
    const raw = req.headers?.["last-event-id"];
    const text = Array.isArray(raw) ? raw[0] : raw;
    if (!text || !/^\d+$/.test(text.trim())) return null;
    const id = Number(text.trim());
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };

  return {
    size: () => clients.size,
    isFull: () => clients.size >= maxClients,
    add(
      req: IncomingMessage,
      res: ServerResponse,
      startupNotice?: DesktopEvent,
      isAuthorized?: () => boolean,
    ) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      clients.set(res, isAuthorized);
      const cleanup = () => clients.delete(res);
      req.on("close", cleanup);
      res.on("close", cleanup);
      res.on("error", cleanup);
      safeWrite(res, ": connected\n\n");
      const lastId = parseLastEventId(req);
      if (lastId !== null) {
        const restarted = lastId > seq;
        const gapped =
          !restarted &&
          ((ring.length > 0 && lastId < ring[0].id - 1) || (ring.length === 0 && lastId < seq));
        if (restarted || gapped) {
          safeWrite(
            res,
            `event: resync\ndata: ${JSON.stringify({ reason: restarted ? "restart" : "gap" })}\n\n`,
          );
          if (restarted && startupNotice) {
            safeWrite(res, `data: ${JSON.stringify(startupNotice)}\n\n`);
          }
        }
        for (const item of ring) {
          if (!clients.has(res)) break;
          if (restarted || item.id > lastId) safeWrite(res, item.frame);
        }
      } else if (startupNotice) {
        safeWrite(res, `data: ${JSON.stringify(startupNotice)}\n\n`);
      }
    },
    broadcast(event: DesktopEvent) {
      seq += 1;
      const frame = `id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`;
      ring.push({ id: seq, frame });
      if (ring.length > MAX_REPLAY_EVENTS) {
        ring.splice(0, ring.length - MAX_REPLAY_EVENTS);
      }
      if (clients.size === 0) return;
      for (const [client, isAuthorized] of clients) {
        if (isAuthorized && !isAuthorized()) {
          endClient(client);
          continue;
        }
        safeWrite(client, frame);
      }
    },
    heartbeat() {
      pruneUnauthorized();
      for (const client of clients.keys()) {
        safeWrite(client, ": ping\n\n");
      }
    },
    pruneUnauthorized,
    closeAll() {
      for (const client of clients.keys()) {
        endClient(client);
      }
      clients.clear();
    },
  };
}
