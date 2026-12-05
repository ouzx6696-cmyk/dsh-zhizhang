/**
 * 头条图文统一视觉字符（字素簇）长度计数与代理对安全截断。
 * 使用 Intl.Segmenter("zh-CN", { granularity: "grapheme" })，使汉字、扩展区汉字、
 * 组合字符与复合 emoji（含 ZWJ / 变体选择符）均按视觉 1 字计，全包单一真源。
 */
const GRAPHEME_SEGMENTER = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });

export function countTitleLength(text: string): number {
  let count = 0;
  for (const _ of GRAPHEME_SEGMENTER.segment(text)) count += 1;
  return count;
}

export function sliceGraphemes(text: string, max: number): string {
  if (max <= 0) return "";
  let out = "";
  let count = 0;
  for (const seg of GRAPHEME_SEGMENTER.segment(text)) {
    if (count >= max) break;
    out += seg.segment;
    count += 1;
  }
  return out;
}
