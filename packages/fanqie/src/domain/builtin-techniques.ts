import { TechniqueCardSchema, type TechniqueCard } from "../pipelines/dissect/schemas.js";
import { BUILTIN_TECHNIQUES_PART_1 } from "./builtin-techniques-1.js";
import { BUILTIN_TECHNIQUES_PART_2 } from "./builtin-techniques-2.js";
import { BUILTIN_TECHNIQUES_PART_3 } from "./builtin-techniques-3.js";
import { BUILTIN_TECHNIQUES_PART_4 } from "./builtin-techniques-4.js";
import { BUILTIN_TECHNIQUES_PART_5 } from "./builtin-techniques-5.js";
import {
  expandTechniqueQuery,
  extractBigramTokens,
  SYMPTOM_TECHNIQUE_INDEX,
  type SymptomTechniqueEntry,
} from "./builtin-techniques-index.js";

export const BUILTIN_TECHNIQUE_SOURCE_ID = "builtin-fanqie-techniques";
export const BUILTIN_TECHNIQUE_SOURCE_TITLE = "番茄网文内置技法库（9类精选）";

export { SYMPTOM_TECHNIQUE_INDEX, type SymptomTechniqueEntry };

let cachedCards: TechniqueCard[] | undefined;

export function isBuiltinLibrarySource(sourceId: string): boolean {
  return sourceId.trim().toLowerCase() === BUILTIN_TECHNIQUE_SOURCE_ID;
}

export function buildSymptomIndexMap(): Record<string, readonly string[]> {
  return Object.fromEntries(SYMPTOM_TECHNIQUE_INDEX.map((e) => [e.symptom, e.cardIds]));
}

/** 返回经过 schema 校验的内置 9 类精选技法卡列表。 */
export function listBuiltinTechniqueCards(): TechniqueCard[] {
  if (!cachedCards) {
    const merged = [
      ...BUILTIN_TECHNIQUES_PART_1,
      ...BUILTIN_TECHNIQUES_PART_2,
      ...BUILTIN_TECHNIQUES_PART_5,
      ...BUILTIN_TECHNIQUES_PART_3,
      ...BUILTIN_TECHNIQUES_PART_4,
    ];
    cachedCards = merged.map((card, idx) =>
      TechniqueCardSchema(card, `builtin-techniques[${idx}]`),
    );
  }
  return cachedCards.map((card) => ({
    ...card,
    ...(card.steps ? { steps: [...card.steps] } : {}),
    ...(card.replaceables ? { replaceables: [...card.replaceables] } : {}),
    ...(card.mustNotCopy ? { mustNotCopy: [...card.mustNotCopy] } : {}),
    ...(card.bannedDiction ? { bannedDiction: [...card.bannedDiction] } : {}),
  }));
}

/** 生成内置技法库症状索引与总览 Markdown 报告。 */
export function buildBuiltinTechniqueReport(): string {
  const cards = listBuiltinTechniqueCards();
  const rows = SYMPTOM_TECHNIQUE_INDEX.map(
    (item) => `| ${item.symptom} | ${item.rootCause} | ${item.cardIds.join("、")} |`,
  );
  return [
    `# ${BUILTIN_TECHNIQUE_SOURCE_TITLE}`,
    "",
    `> 共收录 9 大类 ${cards.length} 项网文创作核心技法（只读内置，可直接按症状检索或绑定到作品/章节上下文）。`,
    "",
    "## 按创作症状快速定位",
    "",
    "| 当前症状 | 先判断根因 | 推荐技法卡 ID |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export function splitSearchTerms(raw: string): string[] {
  return expandTechniqueQuery(raw).terms;
}

/** 按症状或关键词检索内置技法卡，结合同义扩展、症状定位与二字切片重排。 */
export function searchBuiltinTechniques(
  query: string,
  opts: { category?: string; limit?: number } = {},
): { symptomMatches: SymptomTechniqueEntry[]; cards: TechniqueCard[] } {
  const cards = listBuiltinTechniqueCards();
  const { terms, bigrams } = expandTechniqueQuery(query);
  const category = opts.category?.trim();
  const limit = opts.limit ?? 8;

  const symptomMatches =
    terms.length === 0
      ? []
      : SYMPTOM_TECHNIQUE_INDEX.filter((entry) => {
          const hay = `${entry.symptom} ${entry.rootCause} ${entry.methodHint}`.toLowerCase();
          if (terms.some((t) => hay.includes(t) || entry.symptom.includes(t))) return true;
          const hitBigrams = bigrams.filter((bg) => bg.length >= 2 && hay.includes(bg));
          return hitBigrams.length >= 2;
        });

  const boostedIds = new Set(symptomMatches.flatMap((m) => m.cardIds));

  const scored: Array<{ card: TechniqueCard; score: number }> = [];
  for (const card of cards) {
    if (category && card.category !== category) continue;
    let score = boostedIds.has(card.id) ? 6 : 0;
    const hay = [
      card.title,
      card.category,
      card.pattern,
      card.usage,
      card.transfer ?? "",
      card.failWhen ?? "",
    ]
      .join(" ")
      .toLowerCase();
    for (const term of terms) {
      if (card.title.toLowerCase().includes(term)) score += 5;
      if (card.category.toLowerCase().includes(term)) score += 3;
      if (hay.includes(term)) score += 2;
    }
    if (bigrams.length > 0) {
      const hayBigrams = new Set(extractBigramTokens(hay));
      let gramHits = 0;
      for (const bg of bigrams) {
        if (hayBigrams.has(bg)) gramHits += 1;
      }
      score += Math.min(6, gramHits);
    }
    if (terms.length === 0 || score > 0) {
      scored.push({ card, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    symptomMatches,
    cards: scored.slice(0, Math.max(1, limit)).map((s) => s.card),
  };
}
