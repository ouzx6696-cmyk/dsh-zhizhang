import { AppError } from "../errors/app-error.js";
import { isRecord, toJsonSchema, type JsonSchema, type Parser } from "./parse.js";

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function extractBalancedJson(raw: string): string | undefined {
  let start = -1;
  let openChar = "";
  let closeChar = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "{" || ch === "[") {
      start = i;
      openChar = ch;
      closeChar = ch === "{" ? "}" : "]";
      break;
    }
  }
  if (start === -1) return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }
  return undefined;
}

function parseRawJson(raw: string): unknown {
  const unwrapped = stripCodeFences(raw);
  try {
    return JSON.parse(unwrapped);
  } catch (firstErr) {
    const extracted = extractBalancedJson(unwrapped);
    if (extracted && extracted !== unwrapped) {
      return JSON.parse(extracted);
    }
    throw firstErr;
  }
}

function pruneAgainstSchema(value: unknown, schema: JsonSchema | undefined): unknown {
  if (!schema || !isRecord(schema)) return value;
  if (Array.isArray(value)) {
    const itemSchema = isRecord(schema.items) ? schema.items : undefined;
    return itemSchema ? value.map((item) => pruneAgainstSchema(item, itemSchema)) : value;
  }
  if (!isRecord(value)) return value;
  if (schema.type !== "object" || !isRecord(schema.properties)) return value;

  const props = schema.properties;
  const strict = schema.additionalProperties === false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (Object.hasOwn(props, k)) {
      const childSchema = isRecord(props[k]) ? props[k] : undefined;
      Object.defineProperty(out, k, {
        value: pruneAgainstSchema(v, childSchema),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else if (!strict) {
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

export function parseModelJson<T>(raw: string, parser: Parser<T>, source = "model"): T {
  let parsed: unknown;
  try {
    parsed = parseRawJson(raw);
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err);
    throw new AppError("model.output_invalid", `${source}: 模型返回非合法 JSON（${cause}）`, {
      source,
      cause,
    });
  }

  const cleaned = pruneAgainstSchema(parsed, toJsonSchema(parser));
  try {
    return parser(cleaned, source);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new AppError("model.output_invalid", `${source}: 输出结构不符合契约（${msg}）`, {
      source,
      cause: msg,
    });
  }
}
