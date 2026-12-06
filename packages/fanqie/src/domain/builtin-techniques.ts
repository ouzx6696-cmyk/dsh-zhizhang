import rawBuiltinTechniques from "./builtin-techniques.json" with { type: "json" };
import { TechniqueCardSchema, type TechniqueCard } from "./dissect.js";
import {
  expandTechniqueQuery,
  extractBigramTokens,
  SYMPTOM_TECHNIQUE_INDEX,
  type SymptomTechniqueEntry,
} from "./builtin-techniques-index.js";

export const BUILTIN_TECHNIQUE_SOURCE_ID = "builtin-fanqie-techniques";
export const BUILTIN_TECHNIQUE_SOURCE_TITLE = "番茄网文内置技法库（9类精选）";

export { SYMPTOM_TECHNIQUE_INDEX, type SymptomTechniqueEntry };

interface IndexedCard {
  card: TechniqueCard;
  titleLower: string;
  categoryLower: string;
  hay: string;
  bigrams: ReadonlySet<string>;
}

let cachedIndex: IndexedCard[] | undefined;

function getIndexedCards(): readonly IndexedCard[] {
  if (!cachedIndex) {
    const rawList: readonly unknown[] = Array.isArray(rawBuiltinTechniques)
      ? rawBuiltinTechniques
      : [];
    cachedIndex = rawList.map((raw, idx) => {
      const card = TechniqueCardSchema(raw, `builtin-techniques[${idx}]`);
      const titleLower = card.title.toLowerCase();
      const categoryLower = card.category.toLowerCase();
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
      return {
        card,
        titleLower,
        categoryLower,
        hay,
        bigrams: new Set(extractBigramTokens(hay)),
      };
    });
  }
  return cachedIndex;
}

export function isBuiltinLibrarySource(sourceId: string): boolean {
  return sourceId.trim().toLowerCase() === BUILTIN_TECHNIQUE_SOURCE_ID;
}

export function buildSymptomIndexMap(): Record<string, readonly string[]> {
  return Object.fromEntries(SYMPTOM_TECHNIQUE_INDEX.map((e) => [e.symptom, e.cardIds]));
}

function cloneCard(card: TechniqueCard): TechniqueCard {
  return {
    ...card,
    ...(card.steps ? { steps: [...card.steps] } : {}),
    ...(card.replaceables ? { replaceables: [...card.replaceables] } : {}),
    ...(card.mustNotCopy ? { mustNotCopy: [...card.mustNotCopy] } : {}),
    ...(card.bannedDiction ? { bannedDiction: [...card.bannedDiction] } : {}),
  };
}

/** 返回经过 schema 校验的内置 9 类精选技法卡列表（防调用方原地修改污染只读缓存）。 */
export function listBuiltinTechniqueCards(): TechniqueCard[] {
  return getIndexedCards().map(({ card }) => cloneCard(card));
}

/** 生成内置技法库症状索引与总览 Markdown 报告。 */
export function buildBuiltinTechniqueReport(): string {
  const cards = getIndexedCards();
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

/** 按症状或关键词检索内置技法卡，复用预计算二字切片索引并结合同义扩展与症状定位。 */
export function searchBuiltinTechniques(
  query: string,
  opts: { category?: string; limit?: number } = {},
): { symptomMatches: SymptomTechniqueEntry[]; cards: TechniqueCard[] } {
  const indexed = getIndexedCards();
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
  for (const item of indexed) {
    if (category && item.card.category !== category) continue;
    let score = boostedIds.has(item.card.id) ? 6 : 0;
    for (const term of terms) {
      if (item.titleLower.includes(term)) score += 5;
      if (item.categoryLower.includes(term)) score += 3;
      if (item.hay.includes(term)) score += 2;
    }
    if (bigrams.length > 0) {
      let gramHits = 0;
      for (const bg of bigrams) {
        if (bg.length >= 2 && item.bigrams.has(bg)) gramHits += 1;
      }
      score += Math.min(6, gramHits);
    }
    if (terms.length === 0 || score > 0) {
      scored.push({ card: item.card, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    symptomMatches,
    cards: scored.slice(0, Math.max(1, limit)).map((s) => cloneCard(s.card)),
  };
}
