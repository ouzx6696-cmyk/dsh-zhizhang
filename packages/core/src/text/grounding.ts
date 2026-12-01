/**
 * 文本截断与逐字引文定位原语（供审读、事实核查与拆解引文核验共用）。
 */

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const GROUNDING_CORE_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff0-9A-Za-z]/g;

export type QuoteLocateStatus = "verified" | "partial" | "unverified";

export interface QuoteLocateResult {
  status: QuoteLocateStatus;
  sourceLine?: number;
  overlap: number;
}

/** 按最大字符数安全截断文本并返回是否发生截断（不撕裂 UTF-16 代理对）。 */
export function clipText(text: string, maxChars: number): { text: string; truncated: boolean } {
  let limit = Math.max(0, Math.floor(maxChars));
  if (text.length <= limit) return { text, truncated: false };
  if (limit > 0) {
    const code = text.charCodeAt(limit - 1);
    if (code >= 0xd800 && code <= 0xdbff) limit -= 1;
  }
  return { text: text.slice(0, limit), truncated: true };
}

/** 提取文本中的核心汉字序列（去标点、空白与非汉字字符）。 */
export function extractCjkCore(text: string): string {
  return (text.match(CJK_RE) ?? []).join("");
}

/** 提取用于引文定位的核心字符序列（汉字 + ASCII 字母小写 + 数字）。 */
function extractGroundingCore(text: string): string {
  return (text.match(GROUNDING_CORE_RE) ?? []).join("").toLowerCase();
}

/** 规范化空白用于逐字引文比对（保留标点与数字，折叠连续空白）。 */
export function normalizeQuoteWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 在已规范化空白的源文本中检查引文是否存在逐字命中。 */
export function hasNormalizedQuote(normalizedSource: string, quote: string): boolean {
  const target = normalizeQuoteWhitespace(quote);
  return target.length > 0 && normalizedSource.includes(target);
}

/**
 * 核对引文是否为原文逐字内容（去标点与空白后比对核心汉字/数字/字母串，返回行号与重合率）。
 * - exact hit → verified + sourceLine + overlap=1
 * - longest common slice >= 50% → partial + sourceLine + overlap
 * - otherwise → unverified
 */
export function locateQuote(
  sourceText: string,
  quote: string,
  opts?: { minCoreLen?: number },
): QuoteLocateResult {
  const minCoreLen = opts?.minCoreLen ?? 4;
  const target = extractGroundingCore(quote);
  if (target.length < minCoreLen) {
    return { status: "unverified", overlap: 0 };
  }

  const lines = sourceText.split(/\r?\n/);
  const chars: string[] = [];
  const lineOf: number[] = [];
  for (let no = 0; no < lines.length; no++) {
    const core = extractGroundingCore(lines[no]);
    for (let j = 0; j < core.length; j++) {
      chars.push(core[j]);
      lineOf.push(no + 1);
    }
  }
  const src = chars.join("");
  const exactPos = src.indexOf(target);
  if (exactPos >= 0) {
    return { status: "verified", sourceLine: lineOf[exactPos], overlap: 1 };
  }

  const probeLen = Math.max(minCoreLen, Math.floor(target.length / 2));
  let bestMatch = 0;
  let bestLine: number | undefined;
  for (let start = 0; start <= target.length - probeLen; start++) {
    const sub = target.slice(start, start + probeLen);
    let hit = src.indexOf(sub);
    while (hit >= 0) {
      let len = probeLen;
      while (
        start + len < target.length &&
        hit + len < src.length &&
        target[start + len] === src[hit + len]
      ) {
        len += 1;
      }
      if (len > bestMatch) {
        bestMatch = len;
        bestLine = lineOf[hit];
      }
      hit = src.indexOf(sub, hit + 1);
    }
  }
  const rawRatio = bestMatch / target.length;
  const overlap = Number(rawRatio.toFixed(2));
  return {
    status: rawRatio >= 0.5 ? "partial" : "unverified",
    ...(bestLine !== undefined ? { sourceLine: bestLine } : {}),
    overlap,
  };
}
