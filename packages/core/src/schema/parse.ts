import { AppError } from "../errors/app-error.js";

const SCHEMA_META = Symbol("zhizhang.schema.meta");

export type JsonSchema = Record<string, unknown>;

interface SchemaMeta {
  schema: JsonSchema;
  optional?: boolean;
}

export type Parser<T> = ((v: unknown, path?: string) => T) & {
  readonly [SCHEMA_META]?: SchemaMeta;
};
export type Infer<P> = P extends Parser<infer T> ? T : never;

function attach<T>(fn: (v: unknown, path?: string) => T, meta: SchemaMeta): Parser<T> {
  return Object.assign(fn, { [SCHEMA_META]: meta });
}

function fail(path: string, msg: string): never {
  throw new AppError("input.invalid", `${path}: ${msg}`, { path });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toJsonSchema(parser: Parser<unknown>): JsonSchema {
  return parser[SCHEMA_META]?.schema ?? {};
}

export function desc<T>(parser: Parser<T>, description: string): Parser<T> {
  const prev = parser[SCHEMA_META];
  return attach((v, path) => parser(v, path), {
    optional: prev?.optional,
    schema: { ...(prev?.schema ?? {}), description },
  });
}

export function str(opts?: { min?: number; max?: number; trim?: boolean }): Parser<string> {
  const schema: JsonSchema = {
    type: "string",
    ...(opts?.min !== undefined ? { minLength: opts.min } : {}),
    ...(opts?.max !== undefined ? { maxLength: opts.max } : {}),
  };
  return attach(
    (v, path = "$") => {
      if (typeof v !== "string") fail(path, "expected string");
      const s = opts?.trim ? v.trim() : v;
      if (opts?.min !== undefined && s.length < opts.min) fail(path, `min length ${opts.min}`);
      if (opts?.max !== undefined && s.length > opts.max) fail(path, `max length ${opts.max}`);
      return s;
    },
    { schema },
  );
}

export function int(opts?: { min?: number; max?: number }): Parser<number> {
  const schema: JsonSchema = {
    type: "integer",
    ...(opts?.min !== undefined ? { minimum: opts.min } : {}),
    ...(opts?.max !== undefined ? { maximum: opts.max } : {}),
  };
  return attach(
    (v, path = "$") => {
      if (typeof v !== "number" || !Number.isInteger(v)) fail(path, "expected integer");
      if (opts?.min !== undefined && v < opts.min) fail(path, `min ${opts.min}`);
      if (opts?.max !== undefined && v > opts.max) fail(path, `max ${opts.max}`);
      return v;
    },
    { schema },
  );
}

export function num(opts?: { min?: number; max?: number }): Parser<number> {
  const schema: JsonSchema = {
    type: "number",
    ...(opts?.min !== undefined ? { minimum: opts.min } : {}),
    ...(opts?.max !== undefined ? { maximum: opts.max } : {}),
  };
  return attach(
    (v, path = "$") => {
      if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "expected finite number");
      if (opts?.min !== undefined && v < opts.min) fail(path, `min ${opts.min}`);
      if (opts?.max !== undefined && v > opts.max) fail(path, `max ${opts.max}`);
      return v;
    },
    { schema },
  );
}

export const bool: Parser<boolean> = attach(
  (v, path = "$") => {
    if (typeof v !== "boolean") fail(path, "expected boolean");
    return v;
  },
  { schema: { type: "boolean" } },
);

export function lit<const L extends readonly string[]>(...values: L): Parser<L[number]> {
  return attach(
    (v, path = "$") => {
      const matched = typeof v === "string" ? values.find((item) => item === v) : undefined;
      if (matched === undefined) {
        fail(path, `expected one of ${values.join("|")}`);
      }
      return matched;
    },
    { schema: { type: "string", enum: [...values] } },
  );
}

/** 先按 parser 校验，再把结果映射为新值；JSON Schema 与 optional 元数据沿用原 parser。 */
export function map<T, U>(parser: Parser<T>, fn: (value: T) => U): Parser<U> {
  const prev = parser[SCHEMA_META];
  return attach((v, path = "$") => fn(parser(v, path)), {
    optional: prev?.optional,
    schema: prev?.schema ?? {},
  });
}

export function arr<T>(item: Parser<T>, opts?: { max?: number }): Parser<T[]> {
  const schema: JsonSchema = {
    type: "array",
    items: toJsonSchema(item),
    ...(opts?.max !== undefined ? { maxItems: opts.max } : {}),
  };
  return attach(
    (v, path = "$") => {
      if (!Array.isArray(v)) fail(path, "expected array");
      if (opts?.max !== undefined && v.length > opts.max) fail(path, `max items ${opts.max}`);
      return v.map((el, idx) => item(el, `${path}[${idx}]`));
    },
    { schema },
  );
}

type ObjOptionalKeys<S extends Record<string, Parser<unknown>>> = {
  [K in keyof S]: unknown extends ReturnType<S[K]>
    ? never
    : undefined extends ReturnType<S[K]>
      ? K
      : never;
}[keyof S];

type ObjRequiredKeys<S extends Record<string, Parser<unknown>>> = Exclude<
  keyof S,
  ObjOptionalKeys<S>
>;

type ObjResult<S extends Record<string, Parser<unknown>>> = {
  [K in ObjRequiredKeys<S>]: ReturnType<S[K]>;
} & {
  [K in ObjOptionalKeys<S>]?: Exclude<ReturnType<S[K]>, undefined>;
};

function isParsedObject<S extends Record<string, Parser<unknown>>>(
  value: unknown,
  shape: S,
  strict: boolean,
): value is ObjResult<S> {
  if (!isRecord(value)) return false;
  if (strict) {
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key)) return false;
    }
  }
  return true;
}

export function obj<S extends Record<string, Parser<unknown>>>(
  shape: S,
  opts: { strict?: boolean } = { strict: true },
): Parser<ObjResult<S>> {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [key, parser] of Object.entries(shape)) {
    const meta = parser[SCHEMA_META];
    properties[key] = meta?.schema ?? {};
    if (!meta?.optional) required.push(key);
  }
  const strict = opts.strict !== false;
  const schema: JsonSchema = {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    ...(strict ? { additionalProperties: false } : {}),
  };
  return attach(
    (v, path = "$") => {
      if (!isRecord(v)) {
        fail(path, "expected object");
      }
      if (strict) {
        for (const key of Object.keys(v)) {
          if (!Object.hasOwn(shape, key)) {
            fail(`${path}.${key}`, `unknown key "${key}"`);
          }
        }
      }
      const out: Record<string, unknown> = {};
      for (const [key, parser] of Object.entries(shape)) {
        const rawVal = Object.hasOwn(v, key) ? v[key] : undefined;
        const parsed = parser(rawVal, `${path}.${key}`);
        if (parsed !== undefined) {
          Object.defineProperty(out, key, {
            value: parsed,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      if (!isParsedObject(out, shape, strict)) {
        fail(path, "invalid object shape");
      }
      return out;
    },
    { schema },
  );
}

export function opt<T>(parser: Parser<T>): Parser<T | undefined> {
  const prev = parser[SCHEMA_META];
  return attach((v, path = "$") => (v === undefined ? undefined : parser(v, path)), {
    optional: true,
    schema: prev?.schema ?? {},
  });
}

export function nullable<T>(parser: Parser<T>): Parser<T | null> {
  const inner = toJsonSchema(parser);
  return attach((v, path = "$") => (v === null ? null : parser(v, path)), {
    schema: { anyOf: [inner, { type: "null" }] },
  });
}

export function record<T>(valParser: Parser<T>): Parser<Record<string, T>> {
  return attach(
    (v, path = "$") => {
      if (!isRecord(v)) {
        fail(path, "expected record");
      }
      const out: Record<string, T> = {};
      for (const [k, val] of Object.entries(v)) {
        Object.defineProperty(out, k, {
          value: valParser(val, `${path}.${k}`),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    },
    { schema: { type: "object", additionalProperties: toJsonSchema(valParser) } },
  );
}
