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
const SECRET_KEYS = /key|token|secret|password|authorization/i;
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
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer <redacted>")
    .replace(/[A-Za-z]:\\[^\s"',;)]+/g, "<path>")
    .replace(/\/(?:Users|home|var|tmp|mnt)\/[^\s"',;)]+/g, "<path>");
}

function scrub(fields: DiagnosticFields): DiagnosticFields {
  const out: DiagnosticFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEYS.test(key) || TEXT_KEYS.test(key)) continue;
    out[key] = typeof value === "string" ? redactSecretsAndPaths(value).slice(0, 400) : value;
  }
  return out;
}

function scrubObject(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEYS.test(k) || TEXT_KEYS.test(k)) continue;
    out[k] = scrubUnknown(v);
  }
  return out;
}

function scrubUnknown(value: unknown): unknown {
  if (typeof value === "string") return redactSecretsAndPaths(value);
  if (Array.isArray(value)) return value.map((item) => scrubUnknown(item));
  if (typeof value === "object" && value !== null) return scrubObject({ ...value });
  return value;
}

export function createDiagnostics(logDir: string, clock: Clock) {
  const file = path.join(logDir, "main.log");
  let queue = Promise.resolve();

  async function append(line: string): Promise<void> {
    await fs.mkdir(logDir, { recursive: true });
    const size = (await fs.stat(file).catch(() => undefined))?.size ?? 0;
    if (size > MAX_LOG_BYTES) await fs.rename(file, `${file}.1`).catch(() => undefined);
    await fs.appendFile(file, line, "utf8");
  }

  return {
    write(event: string, fields: DiagnosticFields = {}): void {
      const line = `${JSON.stringify({ at: clock.iso(), event, ...scrub(fields) })}\n`;
      queue = queue.then(() => append(line)).catch(() => undefined);
    },
    async export(target: string, summary: Record<string, unknown>): Promise<void> {
      await queue;
      const tail = ((await readTextIfExists(file)) ?? "")
        .split("\n")
        .filter(Boolean)
        .slice(-400)
        .map((line) => redactSecretsAndPaths(line));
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
