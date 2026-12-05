export interface ForbiddenWordHit {
  word: string;
  count: number;
  sample: string;
}

export interface ForbiddenScanResult {
  hits: ForbiddenWordHit[];
  totalHits: number;
}

export interface PlatformCopyOptions {
  indent?: boolean;
  stripMarkdown?: boolean;
  normalizeQuotes?: boolean;
}

export const DEFAULT_FORBIDDEN_HINTS: readonly string[] = [
  "TODO",
  "FIXME",
  "待写",
  "待补充",
  "占位符",
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sampleAround(body: string, idx: number, len: number): string {
  const start = Math.max(0, idx - 10);
  const end = Math.min(body.length, idx + len + 10);
  return body.slice(start, end).replace(/\s+/g, " ").trim();
}

/** 扫描正文中的自定义违禁词与可选默认残留词（纯 TS 本地运行，零联网）。 */
export function scanForbiddenWords(
  body: string,
  customWords: readonly string[],
  includeDefaults = true,
): ForbiddenScanResult {
  const dict = new Set<string>();
  if (includeDefaults) {
    for (const w of DEFAULT_FORBIDDEN_HINTS) dict.add(w);
  }
  for (const raw of customWords) {
    const clean = raw.trim();
    if (clean) dict.add(clean);
  }

  const hits: ForbiddenWordHit[] = [];
  let totalHits = 0;
  for (const word of dict) {
    const re = new RegExp(escapeRegExp(word), "g");
    let count = 0;
    let firstIdx = -1;
    for (const m of body.matchAll(re)) {
      if (firstIdx < 0) firstIdx = m.index ?? 0;
      count += 1;
    }
    if (count > 0) {
      totalHits += count;
      hits.push({
        word,
        count,
        sample: sampleAround(body, Math.max(0, firstIdx), word.length),
      });
    }
  }
  return { hits: hits.sort((a, b) => b.count - a.count), totalHits };
}

/** 格式化为可直接粘贴到番茄作家后台的纯净正文。 */
export function formatForPlatformCopy(body: string, opts: PlatformCopyOptions = {}): string {
  const indent = opts.indent ?? false;
  const stripMarkdown = opts.stripMarkdown ?? true;
  const normalizeQuotes = opts.normalizeQuotes ?? false;

  let text = body.replace(/\r\n?/g, "\n");
  if (stripMarkdown) {
    text = text
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/```[\s\S]*?```/g, "")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/__([^_\n]+)__/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1");
  }
  if (normalizeQuotes) {
    let open = true;
    text = text.replace(/"/g, () => {
      const q = open ? "“" : "”";
      open = !open;
      return q;
    });
  }
  const paragraphs = text
    .split(/\n+/)
    .map((p) => p.replace(/^[\u3000 \t]+/, "").trimEnd())
    .filter(Boolean)
    .map((p) => (indent ? `\u3000\u3000${p}` : p));
  return paragraphs.join("\n\n");
}
