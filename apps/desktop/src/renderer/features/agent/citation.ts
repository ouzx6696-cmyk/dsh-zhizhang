interface ChapterLike {
  readonly id: string;
  readonly position?: number;
  readonly title: string;
}

export interface CitationMatch {
  chapter: ChapterLike;
  ordinal: number;
  excerpt: string;
}

export function buildCitationIndex(chapters: readonly ChapterLike[]) {
  const byId = new Map<string, number>();
  const byNumber = new Map<number, number>();
  chapters.forEach(({ id, position }, i) => {
    const key = id.toLowerCase();
    if (!byId.has(key)) byId.set(key, i);
    const digits = /(\d+)$/.exec(id);
    const number = position ?? (digits ? Number(digits[1]) : undefined);
    if (number !== undefined && !byNumber.has(number)) byNumber.set(number, i);
  });
  return { chapters, byId, byNumber };
}

export function extractCitation(
  text: string,
  index: ReturnType<typeof buildCitationIndex>,
): CitationMatch | null {
  const { chapters, byId, byNumber } = index;
  if (!chapters.length || !text) return null;
  let chapterIndex = -1;
  const idMatch = /\b(ch-0*(\d+))\b/i.exec(text);
  if (idMatch) {
    const rawId = idMatch[1].toLowerCase();
    chapterIndex = byId.get(rawId) ?? byNumber.get(Number(idMatch[2])) ?? -1;
  }
  if (chapterIndex < 0) {
    const cnMatch = /第\s*(\d+)\s*章/.exec(text);
    if (cnMatch) {
      const n = Number(cnMatch[1]);
      chapterIndex = byNumber.get(n) ?? -1;
      if (
        chapterIndex < 0 &&
        n >= 1 &&
        n <= chapters.length &&
        chapters[n - 1].position === undefined
      )
        chapterIndex = n - 1;
      if (chapterIndex < 0) return null;
    }
  }
  if (chapterIndex < 0) {
    chapterIndex = chapters.findIndex(
      (ch) => ch.title && ch.title.length >= 2 && text.includes(ch.title),
    );
  }
  if (chapterIndex < 0) return null;
  const quoteMatch = /[「“]([^」”]{10,120})[」”]/.exec(text);
  return {
    chapter: chapters[chapterIndex],
    ordinal: chapters[chapterIndex].position ?? chapterIndex + 1,
    excerpt: quoteMatch ? quoteMatch[1] : "",
  };
}
