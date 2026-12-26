import type { NativeSample, StyleContract } from "./types.js";

/** 只核对当前正文，旧样段即使碰巧同文也不自动推断来源。 */
export function verifyNativeSamples(
  style: Pick<StyleContract, "voiceSamples" | "nativeSamples">,
  chapters: readonly { position: number; revision: string; text: string }[],
): { verified: NativeSample[]; pending: string[] } {
  const verified: NativeSample[] = [];
  const pending = new Set(style.voiceSamples.map((s) => s.trim()).filter(Boolean));
  for (const entry of style.nativeSamples ?? []) {
    const chapter = chapters.find((c) => c.position === entry.chapter);
    if (
      chapter &&
      entry.revision &&
      chapter.revision === entry.revision &&
      entry.context.trim() &&
      entry.quote.trim() &&
      chapter.text.includes(entry.quote)
    ) {
      verified.push(entry);
    } else {
      pending.add(entry.quote);
    }
  }
  for (const entry of verified) pending.delete(entry.quote);
  return { verified, pending: [...pending] };
}
