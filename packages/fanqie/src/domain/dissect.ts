/**
 * 拆书量化测绘、分层抽样、技法卡 Schema 与逐字引文核验（纯 TypeScript 模块）。
 */
import { arr, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { locateQuote, type QuoteLocateResult, type QuoteLocateStatus } from "@zhizhang/core/text";
import { countChineseWords } from "./chapter.js";

export type TechniqueLayer = "book" | "arc" | "unit" | "chapter" | "scene" | "line";
export type TechniqueDimension =
  "structure" | "character" | "rhythm" | "hook" | "prose" | "commercial";

export const TechniqueCardSchema = obj({
  id: str({ min: 1 }),
  title: str({ min: 1 }),
  category: str({ min: 1 }),
  pattern: str({ min: 1 }),
  example: str(),
  usage: str(),
  layer: opt(lit("book", "arc", "unit", "chapter", "scene", "line")),
  dimension: opt(lit("structure", "character", "rhythm", "hook", "prose", "commercial")),
  readerWant: opt(str()),
  emotionArc: opt(str()),
  dramaticUnit: opt(str()),
  replaceables: opt(arr(str({ min: 1 }), { max: 12 })),
  mustNotCopy: opt(arr(str({ min: 1 }), { max: 12 })),
  transfer: opt(str()),
  failWhen: opt(str()),
  steps: opt(arr(str({ min: 1 }), { max: 12 })),
  bannedDiction: opt(arr(str({ min: 1 }), { max: 12 })),
  quoteStatus: opt(lit("verified", "partial", "unverified")),
  quoteLine: opt(int({ min: 1 })),
});

export type TechniqueCard = Infer<typeof TechniqueCardSchema>;

const CHAPTER_PAT =
  /^\s*(?:#{1,4}\s*)?(序章|楔子|引子|尾声|番外.*|C\d{3,4}[\s·:：].*|第[零一二三四五六七八九十百千万0-9]{1,6}[章节回幕折]\s*.*)$/;

const HOOK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "悬念提问型", pattern: /[？?]|到底|究竟|是谁|怎么会/ },
  { label: "危机降临型", pattern: /不好|完了|快跑|杀|死|血|猛地|骤然|轰|警报/ },
  { label: "反转揭秘型", pattern: /竟然|居然|原来|根本不是|而是|露出|真正的/ },
  { label: "收获期待型", pattern: /到账|突破|成了|系统|奖励|到手|发财|归我/ },
];

export interface ScannedChapter {
  index: number;
  title: string;
  startLine: number;
  endLine: number;
  charCount: number;
  hookType: string;
  body: string;
}

export interface SamplingReport {
  totalChars: number;
  chapterCount: number;
  sampledCount: number;
  readScope: "full" | "sampled";
  sample: string;
  chunks: string[];
  hookSummary: string;
}

export type QuoteAuditStatus = QuoteLocateStatus;
export type QuoteAuditResult = QuoteLocateResult;

function classifyHook(tail: string): string {
  const matched = HOOK_PATTERNS.filter((h) => h.pattern.test(tail)).map((h) => h.label);
  return matched.length > 0 ? matched.join("+") : "余韵/动作落点型";
}

export function scanSourceChapters(text: string): ScannedChapter[] {
  const lines = text.split(/\r?\n/);
  const headings: Array<{ line: number; title: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.length > 60) continue;
    if (CHAPTER_PAT.test(trimmed)) headings.push({ line: i + 1, title: trimmed });
  }
  if (headings.length === 0) return [];
  return headings.map((h, idx) => {
    const startLine = h.line;
    const endLine = idx + 1 < headings.length ? headings[idx + 1].line - 1 : lines.length;
    const bodyLines = lines
      .slice(startLine, endLine)
      .map((l) => l.trim())
      .filter(Boolean);
    const body = bodyLines.join("\n");
    return {
      index: idx + 1,
      title: h.title,
      startLine,
      endLine,
      charCount: countChineseWords(body),
      hookType: classifyHook(bodyLines.slice(-3).join(" / ")),
      body,
    };
  });
}

export function stratifiedSampleSource(
  text: string,
  maxChunks = 10,
  chunkSize = 4000,
): SamplingReport {
  const totalChars = countChineseWords(text);
  const chapters = scanSourceChapters(text);
  if (chapters.length > 0) {
    const pickedIndices = new Set<number>();
    if (chapters.length <= maxChunks) {
      for (let i = 0; i < chapters.length; i++) pickedIndices.add(i);
    } else {
      for (let i = 0; i < Math.min(3, chapters.length); i++) pickedIndices.add(i);
      for (let i = Math.max(0, chapters.length - 2); i < chapters.length; i++) pickedIndices.add(i);
      const middleSlots = Math.max(0, maxChunks - pickedIndices.size);
      if (middleSlots > 0) {
        const start = 3;
        const end = chapters.length - 2;
        const step = Math.max(1, (end - start) / (middleSlots + 1));
        for (let slot = 1; slot <= middleSlots; slot++) {
          pickedIndices.add(Math.min(end - 1, Math.floor(start + step * slot)));
        }
      }
    }
    const ordered = Array.from(pickedIndices)
      .sort((a, b) => a - b)
      .map((idx) => chapters[idx]);
    const hookCounts = new Map<string, number>();
    for (const ch of ordered) hookCounts.set(ch.hookType, (hookCounts.get(ch.hookType) ?? 0) + 1);
    const hookSummary = Array.from(hookCounts.entries())
      .map(([kind, count]) => `${kind} ${count} 章`)
      .join("；");
    const chunks = ordered.map(
      (ch) =>
        `[第${ch.index}章 ${ch.title} | L${ch.startLine}-${ch.endLine} | ${ch.charCount}字 | 章末:${ch.hookType}]\n${ch.body.slice(0, chunkSize)}`,
    );
    const readScope =
      ordered.length === chapters.length && ordered.every((c) => c.body.length <= chunkSize)
        ? "full"
        : "sampled";
    const sample =
      readScope === "full"
        ? chunks.join("\n\n")
        : chunks
            .map((c) => c.slice(0, Math.max(800, Math.floor(18000 / Math.max(1, chunks.length)))))
            .join("\n\n---\n\n");
    return {
      totalChars,
      chapterCount: chapters.length,
      sampledCount: ordered.length,
      readScope,
      sample: sample || text,
      chunks,
      hookSummary,
    };
  }
  const chunks: string[] = [];
  for (let i = 0; i < text.length && chunks.length < maxChunks; i += chunkSize) {
    chunks.push(text.slice(i, i + chunkSize));
  }
  const readScope = chunks.length * chunkSize >= text.length ? "full" : "sampled";
  const sample =
    readScope === "full"
      ? text
      : chunks
          .map((c) => c.slice(0, Math.max(800, Math.floor(18000 / Math.max(1, chunks.length)))))
          .join("\n\n---\n\n");
  return {
    totalChars,
    chapterCount: 0,
    sampledCount: chunks.length,
    readScope,
    sample,
    chunks,
    hookSummary: "片段样章（未检测到卷章标题）",
  };
}

export function verifyQuoteAgainstSource(sourceText: string, quote: string): QuoteAuditResult {
  return locateQuote(sourceText, quote);
}

export interface QuoteAuditableCard {
  example: string;
  quoteStatus?: QuoteAuditStatus;
  quoteLine?: number;
}

export function auditTechniqueCards<T extends QuoteAuditableCard>(
  sourceText: string,
  cards: readonly T[],
): { cards: T[]; stats: { verified: number; partial: number; unverified: number } } {
  let verified = 0;
  let partial = 0;
  let unverified = 0;
  const audited = cards.map((card) => {
    const check = verifyQuoteAgainstSource(sourceText, card.example);
    if (check.status === "verified") verified += 1;
    else if (check.status === "partial") partial += 1;
    else unverified += 1;
    return {
      ...card,
      quoteStatus: check.status,
      ...(check.sourceLine !== undefined ? { quoteLine: check.sourceLine } : {}),
    };
  });
  return { cards: audited, stats: { verified, partial, unverified } };
}
