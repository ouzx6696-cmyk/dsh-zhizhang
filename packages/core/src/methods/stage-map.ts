import { sha256 } from "../fs/hash.js";

export interface StageTakeRule {
  file: string;
  sections?: string[];
  maxChars?: number;
  when?: Record<string, string | readonly string[]>;
}

export type StageMap = Record<string, { take: StageTakeRule[] }>;

export interface Profile {
  id: string;
  name: string;
  mode: string;
  files: Record<string, string>;
  stageMap: StageMap;
  hash: string;
}

function matchesWhen(
  when: Record<string, string | readonly string[]> | undefined,
  vars?: Record<string, string | undefined>,
): boolean {
  if (!when) return true;
  if (!vars) return false;
  for (const [key, expected] of Object.entries(when)) {
    const actual = Object.hasOwn(vars, key) ? vars[key] : undefined;
    if (actual === undefined) return false;
    if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function extractSections(markdown: string, wanted?: string[]): { text: string; missing: string[] } {
  if (!wanted || wanted.length === 0) {
    return { text: markdown.trim(), missing: [] };
  }
  const lines = markdown.split(/\r?\n/);
  const blocks = new Map<string, string[]>();
  let current: string | undefined;
  let fenceChar: "`" | "~" | undefined;
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker.startsWith("~") ? "~" : "`";
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = undefined;
        fenceLen = 0;
      }
      if (current) blocks.get(current)?.push(line);
      continue;
    }

    if (!fenceChar) {
      if (/^#\s+/.test(line)) {
        current = undefined;
        continue;
      }
      const match = /^##\s+(.+?)\s*$/.exec(line);
      if (match) {
        current = match[1].trim();
        const existing = blocks.get(current);
        if (existing) {
          existing.push("", line);
        } else {
          blocks.set(current, [line]);
        }
        continue;
      }
    }

    if (current) {
      blocks.get(current)?.push(line);
    }
  }

  const out: string[] = [];
  const missing: string[] = [];
  for (const name of wanted) {
    const sec = blocks.get(name);
    if (sec) out.push(sec.join("\n").trim());
    else missing.push(name);
  }
  return { text: out.join("\n\n"), missing };
}

function safeEndIndex(text: string, limit: number): number {
  let end = Math.max(0, Math.min(text.length, limit));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return end;
}

function truncateAtBoundary(content: string, maxChars: number): string {
  const end = safeEndIndex(content, maxChars);
  if (end <= 0) return "";
  const slice = content.slice(0, end);
  const floor = Math.floor(end * 0.6);
  const para = slice.lastIndexOf("\n\n");
  if (para >= floor) return slice.slice(0, para).trimEnd();
  const line = slice.lastIndexOf("\n");
  if (line >= floor) return slice.slice(0, line).trimEnd();
  return slice.trimEnd();
}

export function methodFor(
  profile: Profile,
  stage: string,
  vars?: Record<string, string | undefined>,
): { text: string; hash: string; omitted: string[] } {
  const rule = Object.hasOwn(profile.stageMap, stage) ? profile.stageMap[stage] : undefined;
  if (!rule) {
    return { text: "", hash: sha256(""), omitted: [] };
  }
  const parts: string[] = [];
  const omitted: string[] = [];

  for (const take of rule.take) {
    if (!matchesWhen(take.when, vars)) continue;
    const raw = Object.hasOwn(profile.files, take.file) ? profile.files[take.file] : undefined;
    if (raw === undefined) {
      omitted.push(take.file);
      continue;
    }
    const extracted = extractSections(raw, take.sections);
    for (const m of extracted.missing) omitted.push(`${take.file}#${m}`);
    let content = extracted.text;
    if (take.maxChars !== undefined && content.length > take.maxChars) {
      content = truncateAtBoundary(content, take.maxChars);
      omitted.push(`${take.file}(truncated)`);
    }
    if (content) parts.push(content);
  }

  const text = parts.join("\n\n");
  return { text, hash: sha256(text), omitted };
}
