/**
 * 去敏诊断：滚动日志 logs/main.log（JSON 行）与诊断导出。
 * 只记事件名、错误码、计数与路径；不记正文、提示词、密钥与作者偏好。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { atomicWrite, readTextIfExists } from "@zhizhang/core/fs";
import { FORMAT_VERSION } from "@zhizhang/core/paths";

const MAX_LOG_BYTES = 1024 * 1024;
const SECRET_KEYS =
  /key|token|secret|password|authorization|passcode|passphrase|cookie|credential|bearer/i;
const TEXT_KEYS = /^(text|body|content|prompt|system|user|preferences|summary)$/i;

export type DiagnosticFields = Record<string, string | number | boolean | null | undefined>;

export function toDiagnosticFields(data: Record<string, unknown>): DiagnosticFields {
  const fields: DiagnosticFields = {};
  for (const [k, v] of Object.entries(data)) {
    fields[k] =
      v === null ||
      v === undefined ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
        ? v
        : String(v);
  }
  return fields;
}

function redactSecretsAndPaths(raw: string): string {
  return raw
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/g, "<redacted-key>")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "<redacted-key>")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "<redacted-key>")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "<redacted-key>")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "<redacted-jwt>")
    .replace(/\b[0-9a-f]{16,32}\.[A-Za-z0-9_-]{12,}\b/gi, "<redacted-key>")
    .replace(/Bearer\s+[A-Za-z0-9._+/=-]{8,}/gi, "Bearer <redacted>")
    .replace(/Basic\s+[A-Za-z0-9+/=-]{8,}/gi, "Basic <redacted>")
    .replace(/\bzhizhang_session=[A-Za-z0-9_-]+/gi, "zhizhang_session=<redacted>")
    .replace(
      /(?:"|')?(?:x-api-key|api[_-]?key)(?:"|')?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;&)]+)/gi,
      "api_key=<redacted>",
    )
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"',;)]+/gi, "$1<redacted>")
    .replace(/(https?:\/\/)[^@\s/]+:[^@\s/]+@/gi, "$1<redacted>@")
    .replace(/file:\/\/\/[^\s"',;)]+/gi, "<path>")
    .replace(
      /\\\\[^\\\s"',;)]+\\[^\s"',;)]+(?: [^\s"',;)]+[\\/][^\s"',;)]+| [^\s"',;)]+\.[A-Za-z0-9]{1,8})*/g,
      "<path>",
    )
    .replace(
      /[A-Za-z]:[\\/][^\s"',;)]+(?: [^\s"',;)]+[\\/][^\s"',;)]+| [^\s"',;)]+\.[A-Za-z0-9]{1,8})*/g,
      "<path>",
    )
    .replace(
      /\/(?:Users|home|var|tmp|mnt|opt|root|Volumes|private)\/[^\s"',;)]+(?: [^\s"',;)]+\/[^\s"',;)]+| [^\s"',;)]+\.[A-Za-z0-9]{1,8})*/g,
      "<path>",
    );
}

function scrub(fields: DiagnosticFields): DiagnosticFields {
  const out: DiagnosticFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEYS.test(key) || TEXT_KEYS.test(key)) continue;
    out[key] = typeof value === "string" ? redactSecretsAndPaths(value).slice(0, 400) : value;
  }
  return out;
}

function scrubObject(
  value: Record<string, unknown>,
  seen: WeakSet<object> = new WeakSet(),
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.test(k) || TEXT_KEYS.test(k)) continue;
    out[k] = scrubUnknown(v, seen);
  }
  return out;
}

function scrubUnknown(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "string") return redactSecretsAndPaths(value);
  if (value instanceof Error) {
    const code = Reflect.get(value, "code");
    return {
      name: value.name,
      message: redactSecretsAndPaths(value.message),
      ...(typeof code === "string" ? { code } : {}),
    };
  }
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) return "<circular>";
    seen.add(value);
    if (Array.isArray(value)) return value.map((item) => scrubUnknown(item, seen));
    return scrubObject({ ...value }, seen);
  }
  return value;
}

export function createDiagnostics(logDir: string, clock: Clock) {
  const file = path.join(logDir, "main.log");
  let queue = Promise.resolve();
  let dirReady = false;
  let trackedBytes: number | undefined;

  async function append(line: string): Promise<void> {
    if (!dirReady) {
      await fs.mkdir(logDir, { recursive: true });
      dirReady = true;
    }
    if (trackedBytes === undefined) {
      trackedBytes = (await fs.stat(file).catch(() => undefined))?.size ?? 0;
    }
    if (trackedBytes > MAX_LOG_BYTES) {
      await fs.rename(file, `${file}.1`).catch(() => undefined);
      trackedBytes = 0;
    }
    await fs.appendFile(file, line, "utf8");
    trackedBytes += Buffer.byteLength(line, "utf8");
  }

  return {
    write(event: string, fields: DiagnosticFields = {}): void {
      const line = `${JSON.stringify({ at: clock.iso(), event, ...scrub(fields) })}\n`;
      queue = queue.then(() => append(line)).catch(() => undefined);
    },
    async export(target: string, summary: Record<string, unknown>): Promise<void> {
      await queue;
      const tail = ((await readTextIfExists(file)) ?? "").split("\n").filter(Boolean).slice(-400);
      await atomicWrite(
        target,
        JSON.stringify(
          {
            format: FORMAT_VERSION,
            exportedAt: clock.iso(),
            ...scrubObject(summary),
            log: tail,
          },
          null,
          2,
        ),
      );
    },
  };
}
