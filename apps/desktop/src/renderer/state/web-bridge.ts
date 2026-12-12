/**
 * Web 预览传输桥（DesktopBridge 的浏览器实现）：
 * 当 Electron preload（window.zhizhangBridge）不存在时，通过同源 HttpOnly Cookie + HTTP RPC + SSE 连接后端。
 */
import { isDesktopEvent, isWorkspaceStatus, type DesktopEvent } from "../../shared/events.js";
import type { CommandInput, CommandResult, WorkbenchCommand } from "../../shared/contract/index.js";
import type { DesktopBridge, IpcArgs, IpcChannel, IpcResult, Reply } from "../../shared/ipc.js";
import type { OpenedText } from "../../shared/views.js";

const LONG_CHANNELS = new Set<IpcChannel>(["workbench.call", "models.test", "backup.start"]);

export function triggerWebDownload(url: string, fileName?: string): void {
  const link = document.createElement("a");
  link.href = url;
  if (fileName) link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    "X-Requested-With": "zhizhang",
    ...extra,
  };
}

export async function checkWebAuthStatus(): Promise<{
  required: boolean;
  authenticated: boolean;
}> {
  const res = await fetch("/api/auth/status", {
    headers: authHeaders(),
    credentials: "same-origin",
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const parsed: unknown = await res.json();
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof Reflect.get(parsed, "required") !== "boolean" ||
    typeof Reflect.get(parsed, "authenticated") !== "boolean"
  ) {
    throw new Error("Invalid auth status response");
  }
  return {
    required: Reflect.get(parsed, "required") === true,
    authenticated: Reflect.get(parsed, "authenticated") === true,
  };
}

export async function loginWebPasscode(
  passcode: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    credentials: "same-origin",
    body: JSON.stringify({ passcode }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (res.ok && typeof body === "object" && body !== null && Reflect.get(body, "ok") === true) {
    return { ok: true };
  }
  const errObj = typeof body === "object" && body !== null ? Reflect.get(body, "error") : null;
  const msg =
    typeof errObj === "object" &&
    errObj !== null &&
    typeof Reflect.get(errObj, "message") === "string"
      ? String(Reflect.get(errObj, "message"))
      : "";
  return { ok: false, message: msg };
}

function decodeFileBytes(bytes: Uint8Array): { content: string; encoding: OpenedText["encoding"] } {
  try {
    return {
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, ""),
      encoding: "utf-8",
    };
  } catch {
    return { content: new TextDecoder("gbk").decode(bytes), encoding: "gbk" };
  }
}

const MAX_BROWSER_TEXT_BYTES = 20 * 1024 * 1024;

function pickBrowserTextFile(options: { extensions?: string[] }): Promise<OpenedText | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    const exts = options.extensions ?? ["txt", "md"];
    input.accept = exts.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`)).join(",");
    let settled = false;
    const finish = (value: OpenedText | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file || file.size > MAX_BROWSER_TEXT_BYTES) {
        finish(null);
        return;
      }
      file
        .arrayBuffer()
        .then((buf) => {
          const decoded = decodeFileBytes(new Uint8Array(buf));
          finish({ path: file.name, name: file.name, ...decoded });
        })
        .catch(() => finish(null));
    });
    input.addEventListener("cancel", () => finish(null));
    input.click();
  });
}

function isValidReply<T>(body: unknown): body is Reply<T> {
  if (typeof body !== "object" || body === null) return false;
  const okVal: unknown = Reflect.get(body, "ok");
  if (okVal === true) return "value" in body;
  if (okVal === false) {
    const errVal: unknown = Reflect.get(body, "error");
    return (
      typeof errVal === "object" &&
      errVal !== null &&
      typeof Reflect.get(errVal, "code") === "string" &&
      typeof Reflect.get(errVal, "message") === "string"
    );
  }
  return false;
}

let cachedBridge: DesktopBridge | undefined;

export function getWebDesktopBridge(): DesktopBridge {
  if (cachedBridge) return cachedBridge;

  const listeners = new Set<(event: DesktopEvent) => void>();
  let source: EventSource | null = null;
  let wasDisconnected = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleReconnect(): void {
    if (reconnectTimer || listeners.size === 0) return;
    const delayMs =
      Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttempt, 5)) + Math.floor(Math.random() * 400);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (listeners.size > 0) ensureStream();
    }, delayMs);
  }

  function ensureStream(): void {
    if (source || typeof EventSource === "undefined") return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    source = new EventSource("/api/events", { withCredentials: true });
    source.addEventListener("resync", () => {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("zhizhang:sse-reconnect"));
      }
    });
    source.onopen = () => {
      reconnectAttempt = 0;
      if (!wasDisconnected) return;
      wasDisconnected = false;
      void fetch("/api/rpc/workspace.status", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        credentials: "same-origin",
        body: JSON.stringify({ args: [] }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((reply: unknown) => {
          if (typeof reply === "object" && reply !== null && Reflect.get(reply, "ok") === true) {
            const value: unknown = Reflect.get(reply, "value");
            if (isWorkspaceStatus(value)) {
              const event: DesktopEvent = {
                kind: "workspace.status",
                status: value,
              };
              for (const fn of listeners) fn(event);
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("zhizhang:sse-reconnect"));
          }
        });
    };
    source.onerror = () => {
      wasDisconnected = true;
      if (source && source.readyState === EventSource.CLOSED) {
        source.close();
        source = null;
        scheduleReconnect();
      }
    };
    source.onmessage = (msg) => {
      try {
        const parsed: unknown = JSON.parse(msg.data);
        if (isDesktopEvent(parsed)) {
          for (const fn of listeners) fn(parsed);
        }
      } catch {
        // 忽略格式不合法的事件帧
      }
    };
  }

  function closeStreamIfIdle(): void {
    if (listeners.size === 0) {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectAttempt = 0;
      if (source) {
        source.close();
        source = null;
      }
      wasDisconnected = false;
    }
  }

  async function postRpc<T>(channel: IpcChannel, args: readonly unknown[]): Promise<Reply<T>> {
    try {
      const timeoutMs = LONG_CHANNELS.has(channel) ? 300_000 : 60_000;
      const res = await fetch(`/api/rpc/${encodeURIComponent(channel)}`, {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        credentials: "same-origin",
        body: JSON.stringify({ args }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body: unknown = await res.json().catch(() => null);
      if (isValidReply<T>(body)) {
        return body;
      }
      return {
        ok: false,
        error: {
          code: "network.proxy",
          message: res.ok ? "本地服务返回格式无效" : `本地服务返回 HTTP ${res.status}`,
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: {
          code: "network.proxy",
          message: err instanceof Error ? err.message : "无法连接到本地服务",
        },
      };
    }
  }

  const localHandlers: {
    [K in IpcChannel]?: (...args: IpcArgs<K>) => Promise<Reply<IpcResult<K>>>;
  } = {
    async "dialog.openText"(options) {
      const value = await pickBrowserTextFile(options ?? {});
      return { ok: true, value };
    },
  };

  cachedBridge = {
    async invoke<K extends IpcChannel>(
      channel: K,
      ...args: IpcArgs<K>
    ): Promise<Reply<IpcResult<K>>> {
      const local = localHandlers[channel];
      if (local) return local(...args);
      return postRpc<IpcResult<K>>(channel, args);
    },

    async invokeWorkbench<K extends WorkbenchCommand>(
      command: K,
      input: CommandInput<K>,
    ): Promise<Reply<CommandResult<K>>> {
      return postRpc<CommandResult<K>>("workbench.call", [{ command, input }]);
    },

    subscribe(callback: (event: DesktopEvent) => void): () => void {
      listeners.add(callback);
      ensureStream();
      return () => {
        listeners.delete(callback);
        closeStreamIfIdle();
      };
    },
  };

  return cachedBridge;
}
