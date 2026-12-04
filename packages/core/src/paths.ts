import os from "node:os";
import path from "node:path";
import { lit, type Parser } from "./schema/parse.js";

export const WORKSPACE_META_DIR = ".zhizhang";
export const STATE_ROOT_ENV = "ZHIZHANG_STATE_ROOT";
export const FORMAT_VERSION = "zhizhang/4.0" as const;
export type FormatVersion = typeof FORMAT_VERSION;

export function isReadableFormat(value: unknown): boolean {
  return value === FORMAT_VERSION;
}

/** 磁盘文件的 format 字段：严格校验 zhizhang/4.0。 */
export const formatTag: Parser<FormatVersion> = lit(FORMAT_VERSION);

export function resolveStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[STATE_ROOT_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), WORKSPACE_META_DIR);
}

export function stateSubpath(sub: string, env?: NodeJS.ProcessEnv): string {
  return path.join(resolveStateRoot(env), sub);
}
