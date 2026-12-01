import { TechniqueCardSchema, type TechniqueCard } from "../pipelines/dissect/schemas.js";
import { BUILTIN_TECHNIQUES_PART_1 } from "./builtin-techniques-1.js";
import { BUILTIN_TECHNIQUES_PART_2 } from "./builtin-techniques-2.js";
import { BUILTIN_TECHNIQUES_PART_3 } from "./builtin-techniques-3.js";
import { BUILTIN_TECHNIQUES_PART_4 } from "./builtin-techniques-4.js";
import { BUILTIN_TECHNIQUES_PART_5 } from "./builtin-techniques-5.js";

export const BUILTIN_TECHNIQUE_SOURCE_ID = "builtin-fanqie-techniques";
export const BUILTIN_TECHNIQUE_SOURCE_TITLE = "番茄网文内置技法库（9类精选）";

export interface SymptomTechniqueEntry {
  symptom: string;
  rootCause: string;
  cardIds: readonly string[];
  methodHint: string;
}

export const SYMPTOM_TECHNIQUE_INDEX: readonly SymptomTechniqueEntry[] = [
  {
    symptom: "开头不抓人",
    rootCause: "读者没看清眼下具体处境与最想要的结果",
    cardIds: ["tech-open-01", "tech-open-02", "tech-open-03", "tech-open-07"],
    methodHint: "快爽前300字亮数字账单与障碍；查看 write-chapter 与 rhythm",
  },
  {
    symptom: "主角没魅力",
    rootCause: "缺少基于现实处境的主动选择，或缺少鲜明声线与原则底线",
    cardIds: ["tech-open-05", "tech-gold-06", "tech-loss-03"],
    methodHint: "补足处境、底线与个人声音，忌单纯堆叠性格标签词",
  },
  {
    symptom: "能力沦为装饰",
    rootCause: "金手指或手艺没亲自改变冲突结果，也未制造新问题",
    cardIds: ["tech-gold-01", "tech-gold-02", "tech-gold-03", "tech-gold-04"],
    methodHint: "执行删除检验：删掉这一拍局面是否照样演下去",
  },
  {
    symptom: "对手降智、破局太轻",
    rootCause: "对手没按自身利害与可见信息主动出手，胜负无现场依据",
    cardIds: ["tech-foe-01", "tech-foe-02", "tech-foe-03", "tech-foe-04", "tech-rule-01"],
    methodHint: "给核心对手写明已知处境与可行反制",
  },
  {
    symptom: "爽点发虚、进展乏力",
    rootCause: "回报停在播报和震惊上，未被在场使用、享受或承受",
    cardIds: ["tech-pay-01", "tech-pay-02", "tech-pay-03", "tech-pay-04", "tech-rule-04"],
    methodHint: "压实利害者微反应，顺手落袋真实筹码后及时收口",
  },
  {
    symptom: "中段重复、换皮疲软",
    rootCause: "上一轮结果没改变下一轮起步条件，连着几幕结构同构",
    cardIds: ["tech-gold-02", "tech-pay-02", "tech-rev-08", "tech-end-04"],
    methodHint: "排查中段三红灯，尝试尺度递进、自增殖危机链与爽点轮换",
  },
  {
    symptom: "流水账、场面松散",
    rootCause: "该亲历的博弈被一句话概括，无关过场又拖太长",
    cardIds: ["tech-end-01", "tech-end-02", "tech-pay-08"],
    methodHint: "参照 scene 跳步判据与前后台分工压缩过场",
  },
  {
    symptom: "情感硬塞、无共情",
    rootCause: "情感基础未立先煽情，或表达脱离角色经历口吻",
    cardIds: ["tech-rel-01", "tech-rel-02", "tech-rel-04", "tech-rel-05", "tech-loss-01"],
    methodHint: "多用嘴上照旧手上多给与具体日常物承载，少靠旁白解释",
  },
  {
    symptom: "视角越界、反派密室全知切场",
    rootCause: "叙述脱离当前视点感官与人物知情边界",
    cardIds: ["tech-rev-07", "tech-foe-06", "tech-pay-06"],
    methodHint: "做3秒视角越界自检，严守 bible 知情表",
  },
  {
    symptom: "中后卷滑坡、感叹号失控、合章中缝断层",
    rootCause: "章间微倒带、跨卷情绪重置，或长期靠叹号替代动作",
    cardIds: ["tech-end-03", "tech-end-05", "tech-loss-06"],
    methodHint: "结合机械质检与 fanqie.health 接缝样本做最小手术修订",
  },
  {
    symptom: "反转生硬、像作弊",
    rootCause: "前期未埋实证或人物知情不成立，靠事后补丁翻盘",
    cardIds: ["tech-rev-01", "tech-rev-02", "tech-rev-03", "tech-rev-06"],
    methodHint: "保证前文已给牌面完全真实且在记忆点中留过痕",
  },
  {
    symptom: "团队群像扁平或终局收束无力",
    rootCause: "配角只在需要消息时出场，或结局未能回扣开篇变量",
    cardIds: ["tech-rel-09", "tech-rel-10", "tech-end-06", "tech-end-07"],
    methodHint: "预埋人物私事或旧话，结尾集中改一个变量实现首尾对照",
  },
];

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
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/[\s,，、；;|/]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  return parts.length > 0 ? Array.from(new Set([cleaned, ...parts])) : [cleaned];
}

/** 按症状或关键词检索内置技法卡，兼顾症状定位表与卡片字段匹配。 */
export function searchBuiltinTechniques(
  query: string,
  opts: { category?: string; limit?: number } = {},
): { symptomMatches: SymptomTechniqueEntry[]; cards: TechniqueCard[] } {
  const cards = listBuiltinTechniqueCards();
  const terms = splitSearchTerms(query);
  const category = opts.category?.trim();
  const limit = opts.limit ?? 8;

  const symptomMatches =
    terms.length === 0
      ? []
      : SYMPTOM_TECHNIQUE_INDEX.filter((entry) => {
          const hay = `${entry.symptom} ${entry.rootCause} ${entry.methodHint}`.toLowerCase();
          return terms.some((t) => hay.includes(t) || entry.symptom.includes(t));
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
