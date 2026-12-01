const SEGMENT_RE = /[\u3400-\u9fff\uf900-\ufaff]+|[A-Za-z0-9_]+/g;
const CJK_RE = /^[\u3400-\u9fff\uf900-\ufaff]+$/;

function tokenizeSegment(seg: string): string[] {
  if (!CJK_RE.test(seg)) return [seg.toLowerCase()];
  if (seg.length === 1) return [seg];
  const grams: string[] = [];
  for (let i = 0; i < seg.length - 1; i++) {
    grams.push(seg.slice(i, i + 2));
  }
  return grams;
}

/**
 * 把中英文混合文本切分为供 FTS5 unicode61 索引的二元字词串。
 */
export function toCjkSearchText(input: string): string {
  const tokens: string[] = [];
  for (const match of input.matchAll(SEGMENT_RE)) {
    const seg = match[0];
    if (!seg) continue;
    tokens.push(...tokenizeSegment(seg));
  }
  return tokens.join(" ");
}

function buildTermExpression(term: string): { expr: string | null; singleCjkOnly: boolean } {
  const trimmed = term.trim();
  if (!trimmed) return { expr: null, singleCjkOnly: false };
  const parts: string[] = [];
  let hasSingleCjk = false;
  let hasLongSegment = false;

  for (const match of trimmed.matchAll(SEGMENT_RE)) {
    const seg = match[0];
    if (!seg) continue;
    if (CJK_RE.test(seg)) {
      if (seg.length === 1) {
        hasSingleCjk = true;
      } else {
        hasLongSegment = true;
        const grams = tokenizeSegment(seg);
        parts.push(`"${grams.join(" ")}"`);
      }
    } else {
      hasLongSegment = true;
      parts.push(`"${seg.toLowerCase().replace(/"/g, "")}"`);
    }
  }

  if (parts.length === 0) {
    return { expr: null, singleCjkOnly: hasSingleCjk && !hasLongSegment };
  }
  return { expr: parts.length === 1 ? parts[0] : parts.join(" "), singleCjkOnly: false };
}

/**
 * 为一组检索词构造 FTS5 查询串；若任一词仅为单字汉字或无有效检索词则返回 null（交由全量扫描兜底）。
 */
export function buildCjkFtsQuery(terms: readonly string[]): string | null {
  const clauses: string[] = [];
  for (const term of terms) {
    const built = buildTermExpression(term);
    if (built.singleCjkOnly) return null;
    if (built.expr) clauses.push(built.expr);
  }
  if (clauses.length === 0) return null;
  return clauses.length === 1 ? clauses[0] : clauses.map((c) => `(${c})`).join(" OR ");
}
