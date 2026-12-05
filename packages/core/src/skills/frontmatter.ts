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
  allowedTools?: string[];
  argumentHint?: string;
  disableModelInvocation?: boolean;
  version?: string;
  tags?: string[];
  compatMode?: "standard" | "inferred";
}

export interface ParsedSkillDocument {
  meta: SkillFrontmatter;
  body: string;
}

export interface ParseSkillOptions {
  /** 允许对社区/外部单文件技能在缺少 frontmatter 时由正文推断元数据。 */
  tolerateMissingFrontmatter?: boolean;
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

function indentOf(line: string): number {
  let count = 0;
  while (count < line.length && (line[count] === " " || line[count] === "\t")) count += 1;
  return count;
}

function joinBlockScalar(lines: string[], indicator: string): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const minIndent = nonEmpty.reduce((min, l) => Math.min(min, indentOf(l)), Infinity);
  const stripped = Number.isFinite(minIndent)
    ? lines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l.trimStart()))
    : lines;
  const trimmedLines = stripped.map((l) => l.replace(/\s+$/, ""));
  const folded = indicator.startsWith(">")
    ? trimmedLines
        .map((l) => (l.trim() ? l.trim() : "\n"))
        .join(" ")
        .replace(/ \n /g, "\n")
    : trimmedLines.join("\n");
  return indicator.endsWith("-") ? folded.trim() : folded.trimEnd();
}

function parseYamlHeader(yaml: string, file: string): Record<string, string | string[]> {
  const fields: Record<string, string | string[]> = {};
  const lines = yaml.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const baseIndent = indentOf(rawLine);
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) {
      throw new AppError("storage.format_unsupported", `SKILL.md frontmatter 语法无效：${file}`, {
        file,
        line: trimmed,
      });
    }
    const key = kv[1];
    const rest = kv[2].trim();

    if (/^[|>][+-]?$/.test(rest)) {
      const block: string[] = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (nextLine.trim() !== "" && indentOf(nextLine) <= baseIndent) break;
        block.push(nextLine);
        i += 1;
      }
      fields[key] = joinBlockScalar(block, rest);
      continue;
    }

    if (!rest) {
      const items: string[] = [];
      let sawNestedObject = false;
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        const nextTrim = nextLine.trim();
        if (!nextTrim || nextTrim.startsWith("#")) {
          i += 1;
          continue;
        }
        if (indentOf(nextLine) <= baseIndent) break;
        const listMatch = /^\s*-\s+(.+)$/.exec(nextLine);
        if (listMatch) {
          items.push(unquote(listMatch[1]));
          i += 1;
          continue;
        }
        if (/^[A-Za-z_][\w-]*\s*:/.test(nextTrim)) {
          sawNestedObject = true;
          i += 1;
          continue;
        }
        break;
      }
      fields[key] = sawNestedObject && items.length === 0 ? "" : items;
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      fields[key] = parseInlineArray(rest);
    } else {
      fields[key] = unquote(rest);
    }
  }
  return fields;
}

function listTokens(fields: Record<string, string | string[]>, keys: readonly string[]): string[] {
  for (const key of keys) {
    const val = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (Array.isArray(val)) return val.map((v) => v.trim()).filter(Boolean);
    if (typeof val === "string" && val.trim()) {
      return val
        .split(/[\s,]+/)
        .map((v) => v.trim())
        .filter(Boolean);
    }
  }
  return [];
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

function inferSkillFromBody(
  body: string,
  fallbackId: string,
  defaultMode: string,
): ParsedSkillDocument {
  const lines = body.split(/\r?\n/);
  const heading = lines.find((l) => /^#\s+\S/.test(l));
  const name = heading ? heading.replace(/^#+\s+/, "").trim() : fallbackId;
  const firstPara = lines
    .filter((l) => l.trim() && !/^#+\s/.test(l) && !/^[-*>`|]/.test(l.trim()))
    .slice(0, 2)
    .join(" ")
    .trim();
  const description = (firstPara || name).slice(0, 180);
  const command = fallbackId.replace(/^\/+/, "");
  return {
    meta: {
      id: fallbackId,
      name,
      command,
      description,
      mode: defaultMode,
      styleOverlay: false,
      references: [],
      compatMode: "inferred",
    },
    body,
  };
}

/**
 * 解析标准 SKILL.md（兼容社区只写 name + description 的极简 frontmatter，以及多行块标量/嵌套字段）。
 */
export function parseSkillDocument(
  raw: string,
  fallbackId: string,
  defaultMode: string,
  file: string,
  opts: ParseSkillOptions = {},
): ParsedSkillDocument {
  const normalized = raw.replace(/^\uFEFF/, "");
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(normalized);
  if (!fmMatch) {
    if (opts.tolerateMissingFrontmatter && normalized.trim()) {
      return inferSkillFromBody(normalized.trim(), fallbackId, defaultMode);
    }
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
  const allowedTools = listTokens(fields, ["allowedTools", "allowed-tools"]);
  const argumentHint = strField(fields, "argumentHint") ?? strField(fields, "argument-hint");
  const disableRaw =
    strField(fields, "disableModelInvocation") ?? strField(fields, "disable-model-invocation");
  const disableModelInvocation = disableRaw === "true" || disableRaw === "yes";
  const version = strField(fields, "version");
  const tags = listTokens(fields, ["tags"]);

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
      ...(allowedTools.length > 0 ? { allowedTools } : {}),
      ...(argumentHint ? { argumentHint } : {}),
      ...(disableModelInvocation ? { disableModelInvocation } : {}),
      ...(version ? { version } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      compatMode: "standard",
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
