import { createHash } from "node:crypto";
import { normalizePathKey } from "../fs/sandbox.js";

export function workCacheSessionId(target?: { mode?: string; path?: string }): string {
  const rawPath = target?.path ?? "";
  if (!rawPath) return `work:${target?.mode ?? "default"}`;
  const norm = normalizePathKey(rawPath);
  const hash = createHash("sha256").update(norm).digest("hex").slice(0, 16);
  return `work:${target?.mode ?? "default"}:${hash}`;
}

export interface ContextBlock {
  id: string;
  layer: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  required: boolean;
  tokens: number;
  reason: string;
  source: {
    kind:
      | "outline"
      | "chapter"
      | "bible"
      | "plan"
      | "retrieval"
      | "reference"
      | "author"
      | "library"
      | "source";
    ref: string;
  };
}

export interface ContextPacket {
  prefix: ContextBlock[];
  suffix: ContextBlock[];
  omitted: { id: string; why: string }[];
  estimate: number;
}

export function renderContextPacket(packet: ContextPacket): { system: string; user: string } {
  const system = packet.prefix
    .map((b) => b.text)
    .filter(Boolean)
    .join("\n\n");
  const user = packet.suffix
    .map((b) => b.text)
    .filter(Boolean)
    .join("\n\n");
  return { system, user };
}

/**
 * 为并行扇出子代理拼装字节完全一致的共享系统前缀：
 * 把静态角色指令、已加载 Skill 文本与共享上下文包固定在 system，
 * 让各分支仅在 user 尾部携带差异化路线指令，最大化命中 Shared Prefix Cache。
 */
export function buildSharedPrefixSystem(parts: readonly (string | undefined)[]): string {
  return parts
    .map((p) => p?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
}
