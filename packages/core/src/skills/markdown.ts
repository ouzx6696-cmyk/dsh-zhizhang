/**
 * Markdown 标题切片与段落安全裁剪纯函数：
 * 供 SKILL.md 渐进披露加载器与资产校验器共用。
 */
export function collectMarkdownHeadings(markdown: string): Set<string> {
  const headings = new Set<string>();
  let fenceChar: "`" | "~" | undefined;
  let fenceLen = 0;
  for (const line of markdown.split(/\r?\n/)) {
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
      continue;
    }
    if (fenceChar) continue;
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) headings.add(match[1].trim());
  }
  return headings;
}

export function extractMarkdownSections(
  markdown: string,
  wanted?: readonly string[],
): { text: string; missing: string[] } {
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
        if (existing) existing.push("", line);
        else blocks.set(current, [line]);
        continue;
      }
    }

    if (current) blocks.get(current)?.push(line);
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

export function truncateAtBoundary(content: string, maxChars: number): string {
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
