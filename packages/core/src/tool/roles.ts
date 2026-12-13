export type ModelTier = "primary" | "fast";

export const SUBAGENT_KINDS = [
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
] as const;

export type SubagentKind = (typeof SUBAGENT_KINDS)[number];

export const AGENT_ROLES = ["lead", ...SUBAGENT_KINDS] as const;

export type Role = (typeof AGENT_ROLES)[number];

const SUBAGENT_KIND_SET: ReadonlySet<string> = new Set(SUBAGENT_KINDS);

export function isSubagentKind(value: unknown): value is SubagentKind {
  return typeof value === "string" && SUBAGENT_KIND_SET.has(value);
}
