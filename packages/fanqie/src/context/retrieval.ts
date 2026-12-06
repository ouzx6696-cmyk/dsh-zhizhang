import { sha256 } from "@zhizhang/core/fs";

export interface EarlyChapterDoc {
  chapter: string;
  position: number;
  summary: string;
  body?: string;
  revision?: string;
}

export interface RetrievedChapterHit {
  doc: EarlyChapterDoc;
  score: number;
  matchedTerms: number;
}

export function tokenize2Grams(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!cleaned) return [];
  const tokens: string[] = [];
  for (const seg of cleaned.split(/\s+/)) {
    if (seg.length === 0) continue;
    if (seg.length === 1) {
      tokens.push(seg);
      continue;
    }
    for (let i = 0; i < seg.length - 1; i++) {
      tokens.push(seg.slice(i, i + 2));
    }
  }
  return tokens;
}

interface TokenizedDoc {
  length: number;
  tf: Map<string, number>;
}

const TOKEN_CACHE_MAX = 512;
const tokenCache = new Map<string, TokenizedDoc>();

function getTokenizedDoc(doc: EarlyChapterDoc): TokenizedDoc {
  const body = doc.body ?? "";
  const contentHash = sha256(`${doc.summary}\0${body}`);
  const key = `${doc.chapter}:${doc.position}:${doc.revision ?? ""}:${contentHash}`;
  const cached = tokenCache.get(key);
  if (cached) {
    tokenCache.delete(key);
    tokenCache.set(key, cached);
    return cached;
  }
  const terms = tokenize2Grams(`${doc.summary}\n${body}`);
  const tf = new Map<string, number>();
  for (const term of terms) {
    tf.set(term, (tf.get(term) ?? 0) + 1);
  }
  const entry: TokenizedDoc = { length: terms.length, tf };
  if (tokenCache.size >= TOKEN_CACHE_MAX) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(key, entry);
  return entry;
}

export function retrieveEarlyChaptersWithIdf(
  query: string,
  docs: EarlyChapterDoc[],
  topK = 3,
): { hits: RetrievedChapterHit[]; idfMap: Map<string, number> } {
  const idfMap = new Map<string, number>();
  if (docs.length === 0 || topK <= 0) return { hits: [], idfMap };
  const queryTerms = tokenize2Grams(query);
  if (queryTerms.length === 0) return { hits: [], idfMap };

  const uniqueQueryTerms = Array.from(new Set(queryTerms));
  const tokenizedDocs = docs.map((doc) => ({ doc, ...getTokenizedDoc(doc) }));

  const avgDl =
    tokenizedDocs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, tokenizedDocs.length);
  if (avgDl === 0) return { hits: [], idfMap };

  const N = tokenizedDocs.length;
  for (const term of uniqueQueryTerms) {
    let count = 0;
    for (const d of tokenizedDocs) {
      if ((d.tf.get(term) ?? 0) > 0) count += 1;
    }
    idfMap.set(term, Math.log((N - count + 0.5) / (count + 0.5) + 1));
  }

  const k1 = 1.5;
  const b = 0.75;
  const hits: RetrievedChapterHit[] = [];

  for (const d of tokenizedDocs) {
    let score = 0;
    let matchedTerms = 0;
    for (const term of uniqueQueryTerms) {
      const freq = d.tf.get(term) ?? 0;
      if (freq === 0) continue;
      matchedTerms += 1;
      const idf = idfMap.get(term) ?? 0;
      const tfNorm = (freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * d.length) / avgDl));
      score += idf * tfNorm;
    }
    if (score > 0) {
      hits.push({ doc: d.doc, score, matchedTerms });
    }
  }

  return {
    hits: hits
      .sort(
        (a, bHit) =>
          bHit.score - a.score ||
          bHit.matchedTerms - a.matchedTerms ||
          bHit.doc.position - a.doc.position,
      )
      .slice(0, topK),
    idfMap,
  };
}

export function retrieveEarlyChapters(
  query: string,
  docs: EarlyChapterDoc[],
  topK = 3,
): RetrievedChapterHit[] {
  return retrieveEarlyChaptersWithIdf(query, docs, topK).hits;
}

export function computeQueryTermIdf(query: string, docs: EarlyChapterDoc[]): Map<string, number> {
  const idfMap = new Map<string, number>();
  if (docs.length === 0) return idfMap;
  const uniqueQueryTerms = Array.from(new Set(tokenize2Grams(query)));
  if (uniqueQueryTerms.length === 0) return idfMap;
  const tokenizedDocs = docs.map((doc) => getTokenizedDoc(doc));
  const N = tokenizedDocs.length;
  for (const term of uniqueQueryTerms) {
    let docFreq = 0;
    for (const d of tokenizedDocs) {
      if ((d.tf.get(term) ?? 0) > 0) docFreq += 1;
    }
    idfMap.set(term, Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1));
  }
  return idfMap;
}

export function extractMatchExcerpt(
  text: string,
  query: string,
  maxChars = 140,
  idfMap?: ReadonlyMap<string, number>,
): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;

  const lower = cleaned.toLowerCase();
  const termScore = (term: string): number => {
    if (!idfMap || idfMap.size === 0) return term.length;
    const grams = tokenize2Grams(term);
    if (grams.length === 0) return 0;
    let maxIdf = 0;
    for (const gram of grams) {
      const val = idfMap.get(gram) ?? 0;
      if (val > maxIdf) maxIdf = val;
    }
    return maxIdf;
  };

  const rawTerms = query
    .split(/[\s,，。；;：:、！？!?\n()（）「」【】]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2)
    .sort((a, b) => termScore(b) - termScore(a) || b.length - a.length);

  let hitIndex = -1;
  let hitLen = 0;
  for (const term of rawTerms) {
    const idx = lower.indexOf(term);
    if (idx !== -1) {
      hitIndex = idx;
      hitLen = term.length;
      break;
    }
  }
  if (hitIndex === -1) {
    const grams = tokenize2Grams(query)
      .filter((g) => g.length >= 2)
      .sort((a, b) => (idfMap?.get(b) ?? 0) - (idfMap?.get(a) ?? 0));
    for (const gram of grams) {
      const idx = lower.indexOf(gram);
      if (idx !== -1) {
        hitIndex = idx;
        hitLen = gram.length;
        break;
      }
    }
  }
  if (hitIndex === -1) {
    return `${cleaned.slice(0, maxChars)}…`;
  }

  const half = Math.max(20, Math.floor((maxChars - hitLen) / 2));
  const start = Math.max(0, hitIndex - half);
  const end = Math.min(cleaned.length, start + maxChars);
  const slice = cleaned.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < cleaned.length ? "…" : ""}`;
}
