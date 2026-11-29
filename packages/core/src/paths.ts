import os from "node:os";
import path from "node:path";
import { lit, map, type Parser } from "./schema/parse.js";

export const STATE_DIR_NAME = ".zhizhang";
export const WORKSPACE_META_DIR = ".zhizhang";
export const STATE_ROOT_ENV = "ZHIZHANG_STATE_ROOT";
export const FORMAT_VERSION = "zhizhang/3.0" as const;
export type FormatVersion = typeof FORMAT_VERSION;
/** 仍可读取、下次写入时自动升级为 FORMAT_VERSION 的旧磁盘格式。 */
export const LEGACY_FORMAT_VERSIONS = ["zhizhang/2.0"] as const;

export function isReadableFormat(value: unknown): boolean {
  return value === FORMAT_VERSION || LEGACY_FORMAT_VERSIONS.some((legacy) => legacy === value);
}

/** 磁盘文件的 format 字段：接受当前与旧版标记，统一读成 FORMAT_VERSION。 */
export const formatTag: Parser<FormatVersion> = map(
  lit(FORMAT_VERSION, ...LEGACY_FORMAT_VERSIONS),
  () => FORMAT_VERSION,
);

export function resolveStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[STATE_ROOT_ENV]?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), STATE_DIR_NAME);
}

export function stateSubpath(sub: string, env?: NodeJS.ProcessEnv): string {
  return path.join(resolveStateRoot(env), sub);
}
