import { AppError } from "../errors/app-error.js";
import type { SubagentKind } from "../tool/roles.js";

export interface SkillFrontmatter {
  id: string;
  name: string;
  command: string;
  description: string;
  mode: string;
  when?: string;
  defaultSubagent?: SubagentKind;
  styleOverlay: boolean;
  references: string[];
}

export interface ParsedSkillDocument {
  meta: SkillFrontmatter;
  body: string;
}

function parseSubagentKind(raw: string | undefined): SubagentKind | undefined {
  switch (raw) {
    case "researcher":
    case "reviewer":
    case "drafter":
    case "extractor":
    case "planner":
      return raw;
    default:
      return undefined;
  }
}

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, "\n");
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\" && i + 1 < inner.length) {
        cur += inner[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = undefined;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ",") {
      if (cur.trim()) items.push(unquote(cur));
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(unquote(cur));
  return items;
}

function parseYamlHeader(yaml: string, file: string): Record<string, string | string[]> {
  const fields: Record<string, string | string[]> = {};
  const lines = yaml.split(/\r?\n/);
  let currentListKey: string | undefined;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (currentListKey && /^\s*-\s+(.+)$/.test(rawLine)) {
      const m = /^\s*-\s+(.+)$/.exec(rawLine);
      if (m) {
        const list = fields[currentListKey];
        if (Array.isArray(list)) list.push(unquote(m[1]));
      }
      continue;
    }
    currentListKey = undefined;

    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) {
      throw new AppError("storage.format_unsupported", `SKILL.md frontmatter 语法无效：${file}`, {
        file,
        line: trimmed,
      });
    }
    const key = kv[1];
    const rest = kv[2].trim();
    if (!rest) {
      fields[key] = [];
      currentListKey = key;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      fields[key] = parseInlineArray(rest);
    } else {
      fields[key] = unquote(rest);
    }
  }
  return fields;
}

function strField(fields: Record<string, string | string[]>, key: string): string | undefined {
  const val = Object.hasOwn(fields, key) ? fields[key] : undefined;
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

function arrField(fields: Record<string, string | string[]>, key: string): string[] {
  const val = Object.hasOwn(fields, key) ? fields[key] : undefined;
  if (Array.isArray(val)) return val.map((v) => v.trim()).filter(Boolean);
  if (typeof val === "string" && val.trim()) return [val.trim()];
  return [];
}

/**
 * 解析标准 SKILL.md（兼容社区只写 name + description 的极简 frontmatter）。
 */
export function parseSkillDocument(
  raw: string,
  fallbackId: string,
  defaultMode: string,
  file: string,
): ParsedSkillDocument {
  const normalized = raw.replace(/^\uFEFF/, "");
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!fmMatch) {
    throw new AppError("storage.format_unsupported", `SKILL.md 缺少 YAML frontmatter：${file}`, {
      file,
    });
  }
  const fields = parseYamlHeader(fmMatch[1], file);
  const body = fmMatch[2].trim();
  const id = strField(fields, "id") ?? fallbackId;
  const name = strField(fields, "name") ?? id;
  const rawCommand = strField(fields, "command") ?? id;
  const command = rawCommand.replace(/^\/+/, "");
  const description = strField(fields, "description") ?? name;
  const mode = strField(fields, "mode") ?? defaultMode;
  const when = strField(fields, "when");
  const rawSub = strField(fields, "defaultSubagent") ?? strField(fields, "subagent");
  const defaultSubagent = parseSubagentKind(rawSub);
  const styleOverlayRaw = strField(fields, "styleOverlay");
  const styleOverlay = styleOverlayRaw === "true" || styleOverlayRaw === "yes";
  const references = arrField(fields, "references");

  return {
    meta: {
      id,
      name,
      command,
      description,
      mode,
      ...(when ? { when } : {}),
      ...(defaultSubagent ? { defaultSubagent } : {}),
      styleOverlay,
      references,
    },
    body,
  };
}

function yamlScalar(raw: string): string {
  const clean = raw.replace(/\r?\n/g, " ").trim();
  if (/[:#"'[\]{},&*?|>!%@`]|^\s|\s$/.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return clean;
}

export function formatSkillFrontmatter(
  meta: Partial<SkillFrontmatter> & { name: string; description: string },
): string {
  const lines = ["---"];
  if (meta.id) lines.push(`id: ${yamlScalar(meta.id)}`);
  lines.push(`name: ${yamlScalar(meta.name)}`);
  if (meta.command) lines.push(`command: ${yamlScalar(meta.command.replace(/^\/+/, ""))}`);
  lines.push(`description: ${yamlScalar(meta.description)}`);
  if (meta.mode) lines.push(`mode: ${yamlScalar(meta.mode)}`);
  if (meta.when) lines.push(`when: ${yamlScalar(meta.when)}`);
  if (meta.defaultSubagent) lines.push(`defaultSubagent: ${meta.defaultSubagent}`);
  if (meta.styleOverlay) lines.push("styleOverlay: true");
  if (meta.references && meta.references.length > 0) {
    lines.push("references:");
    for (const ref of meta.references) lines.push(`  - ${yamlScalar(ref)}`);
  }
  lines.push("---");
  return lines.join("\n");
}
