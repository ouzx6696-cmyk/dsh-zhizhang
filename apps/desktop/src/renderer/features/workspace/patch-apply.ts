/** 纯函数：将助手建议的局部原句替换安全锚定并应用到章节正文中。 */

export type PatchApplyResult =
  | { ok: true; nextBody: string; start: number; end: number }
  | { ok: false; reason: "empty" | "not_found" | "ambiguous"; occurrences: number };

export function applySuggestedPatch(
  body: string,
  quote: string,
  replacement: string,
): PatchApplyResult {
  const usesCrlf = body.includes("\r\n");
  const normBody = body.replaceAll("\r\n", "\n");
  const normQuote = quote.replaceAll("\r\n", "\n");
  const normReplacement = replacement.replaceAll("\r\n", "\n");

  if (!normQuote.trim()) {
    return { ok: false, reason: "empty", occurrences: 0 };
  }

  let firstStart = -1;
  let occurrences = 0;
  let cursor = 0;
  while (cursor <= normBody.length) {
    const idx = normBody.indexOf(normQuote, cursor);
    if (idx === -1) break;
    if (occurrences === 0) firstStart = idx;
    occurrences += 1;
    cursor = idx + Math.max(1, normQuote.length);
  }

  if (occurrences === 0) {
    return { ok: false, reason: "not_found", occurrences: 0 };
  }
  if (occurrences > 1) {
    return { ok: false, reason: "ambiguous", occurrences };
  }

  const nextNorm =
    normBody.slice(0, firstStart) + normReplacement + normBody.slice(firstStart + normQuote.length);
  const nextBody = usesCrlf ? nextNorm.replaceAll("\n", "\r\n") : nextNorm;
  return {
    ok: true,
    nextBody,
    start: firstStart,
    end: firstStart + normReplacement.length,
  };
}
