import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextBlock, ContextPacket } from "@zhizhang/core/agent";
import { findOverdueForeshadowing } from "../domain/voice-baseline.js";
import {
  fitItemsByBudget,
  formatEntityLine,
  formatReferenceCard,
  isCraftCard,
  makeBlock,
  type ContextDiagnostics,
} from "./format.js";
import {
  buildActProseBlockWithQuota,
  buildL0TaskBlock,
  buildL3Block,
  buildPlanArcBlock,
  buildStaticCoreText,
  toLayerDiagnostic,
  type ChapterContextInput,
} from "./layers.js";
import {
  extractMatchExcerpt,
  retrieveEarlyChaptersWithIdf,
  type EarlyChapterDoc,
} from "./retrieval.js";

export {
  formatHandoffNatural,
  type BookPlanContext,
  type ContextDiagnostics,
  type ContextLayerDiagnostic,
  type PreviousTextMode,
  type ReferenceCardContext,
} from "./format.js";
export { type ActProseChapter, type ChapterContextInput } from "./layers.js";
export {
  extractMatchExcerpt,
  retrieveEarlyChapters,
  tokenize2Grams,
  type EarlyChapterDoc,
  type RetrievedChapterHit,
} from "./retrieval.js";

export function buildChapterContext(input: ChapterContextInput): ContextPacket {
  const omitted: { id: string; why: string }[] = [];
  const includedCardIds: string[] = [];

  const l0Block = buildL0TaskBlock(input);
  const l3Block = buildL3Block(input);
  const staticCoreText = buildStaticCoreText(input);
  const reserve =
    input.purpose === "draft" && staticCoreText ? estimateTokensRaw(staticCoreText) : 0;
  const baseRequiredTokens = l0Block.tokens + (l3Block?.tokens ?? 0) + reserve;
  const actProseRes = buildActProseBlockWithQuota(input, baseRequiredTokens, omitted);
  const l1Block = actProseRes.block;

  const usedCore = (l1Block?.tokens ?? 0) + baseRequiredTokens - reserve;
  let remaining = Math.max(0, input.budget - usedCore);

  const craftCards = (input.referenceCards ?? []).filter(isCraftCard);
  const macroCards = (input.referenceCards ?? []).filter((c) => !isCraftCard(c));

  // 1. Static prefix blocks allocated first so dynamic suffix churn never shifts prefix membership
  let l6StaticCore: ContextBlock | undefined;
  if (staticCoreText) {
    const candidate = makeBlock(
      "l6-static-core",
      6,
      staticCoreText,
      input.purpose === "draft",
      "全书静态核心定位、全局铁律与叙事文风（可跨章缓存）",
      { kind: "plan", ref: "static-core" },
    );
    if (candidate.required || candidate.tokens <= remaining) {
      l6StaticCore = candidate;
      remaining = Math.max(0, remaining - candidate.tokens);
    } else {
      omitted.push({ id: "l6-static-core", why: "超出剩余预算，跳过全书静态核心块" });
    }
  }

  // 2. Static prefix: l6-plan-arc (current volume/act + completed rollups)
  const planArc = buildPlanArcBlock(input, remaining);
  if (planArc.block) {
    remaining = Math.max(0, remaining - planArc.block.tokens);
  }
  if (planArc.droppedRollups > 0) {
    omitted.push({
      id: "l6-plan-arc",
      why: `超出剩余预算，裁剪 ${planArc.droppedRollups} 条阶段记忆摘要`,
    });
  }

  // 3. Dynamic L2 entities allocated BEFORE L6 macro cards so cast canon is never starved
  let l2EntitiesBlock: ContextBlock | undefined;
  if (input.hits.length > 0) {
    const header =
      input.purpose === "draft"
        ? "【在场、关联与全局实体（被动不变量：仅初登场/更换/相关时不写错，常态直呼简称，禁每章打卡贴纸）】"
        : "【在场、关联与全局实体】";
    const fitted = fitItemsByBudget(
      header,
      input.hits,
      (hit) => formatEntityLine(hit, input.view.states),
      remaining,
    );
    if (fitted.lines.length > 0) {
      l2EntitiesBlock = makeBlock(
        "l2-entities",
        2,
        `${header}\n${fitted.lines.join("\n")}`,
        false,
        "按章纲/前文命中与1跳关联纳入（含锁定铁律与状态）",
        { kind: "bible", ref: "entities" },
      );
      remaining = Math.max(0, remaining - l2EntitiesBlock.tokens);
    }
    if (fitted.dropped > 0) {
      omitted.push({
        id: "l2-entities",
        why: `超出剩余预算，裁剪 ${fitted.dropped} 条低权重实体`,
      });
    }
  }

  // 4. Static prefix: l6-macro-cards (work-level reference cards, still placed in prefix for cache)
  let l6MacroCardsBlock: ContextBlock | undefined;
  if (macroCards.length > 0) {
    const header = "【全书参考技法卡（参考机制，不复制）】";
    const fitted = fitItemsByBudget(header, macroCards, formatReferenceCard, remaining);
    if (fitted.lines.length > 0) {
      l6MacroCardsBlock = makeBlock(
        "l6-macro-cards",
        6,
        `${header}\n${fitted.lines.join("\n")}`,
        false,
        "全书参考技法卡（参考机制，不复制）",
        { kind: "reference", ref: "macro-cards" },
      );
      remaining = Math.max(0, remaining - l6MacroCardsBlock.tokens);
      includedCardIds.push(...fitted.kept.map((c) => c.id));
    }
    if (fitted.dropped > 0) {
      omitted.push({
        id: "l6-macro-cards",
        why: `超出剩余预算，裁剪 ${fitted.dropped} 张全书参考卡`,
      });
    }
  }

  // 5. Dynamic L2 craft cards
  let l2CraftBlock: ContextBlock | undefined;
  if (craftCards.length > 0) {
    const header = "【本章实操技法卡（只迁机制，严禁洗稿）】";
    const fitted = fitItemsByBudget(header, craftCards, formatReferenceCard, remaining);
    if (fitted.lines.length > 0) {
      l2CraftBlock = makeBlock(
        "l2-craft",
        2,
        `${header}\n${fitted.lines.join("\n")}`,
        false,
        "本章绑定实操技法卡与防抄袭红线",
        { kind: "reference", ref: "craft-cards" },
      );
      remaining = Math.max(0, remaining - l2CraftBlock.tokens);
      includedCardIds.push(...fitted.kept.map((c) => c.id));
    }
    if (fitted.dropped > 0) {
      omitted.push({ id: "l2-craft", why: `超出剩余预算，裁剪 ${fitted.dropped} 张实操技法卡` });
    }
  }

  // 6. Dynamic L4 recent summaries
  let l4RecentBlock: ContextBlock | undefined;
  if (input.recentSummaries.length > 0) {
    const header = "【近期回顾】";
    const newestFirst = [...input.recentSummaries].sort((a, b) => b.position - a.position);
    const fitted = fitItemsByBudget(
      header,
      newestFirst,
      (s) => `第${s.position}章：${s.summary}`,
      remaining,
    );
    if (fitted.kept.length > 0) {
      const chronological = [...fitted.kept]
        .sort((a, b) => a.position - b.position)
        .map((s) => `第${s.position}章：${s.summary}`);
      l4RecentBlock = makeBlock(
        "l4-recent",
        4,
        `${header}\n${chronological.join("\n")}`,
        false,
        "最近 15 条章节摘要",
        { kind: "bible", ref: "chapters" },
      );
      remaining = Math.max(0, remaining - l4RecentBlock.tokens);
    }
    if (fitted.dropped > 0) {
      omitted.push({ id: "l4-recent", why: `超出剩余预算，裁剪 ${fitted.dropped} 章较早回顾` });
    }
  }

  // 7. Dynamic L5 early chapter retrieval (merge full-body candidates into full summary pool)
  let l5RetrievalBlock: ContextBlock | undefined;
  const earlyCutoff = Math.max(1, input.position - 10);
  const earlyByChapter = new Map<string, EarlyChapterDoc>();
  for (const c of input.bible.chapters) {
    if (c.position < earlyCutoff) {
      earlyByChapter.set(c.chapter, {
        chapter: c.chapter,
        position: c.position,
        summary: c.summary,
      });
    }
  }
  if (input.earlyChapters) {
    for (const doc of input.earlyChapters) {
      const existing = earlyByChapter.get(doc.chapter);
      earlyByChapter.set(doc.chapter, {
        ...existing,
        ...doc,
        summary: doc.summary || existing?.summary || "",
      });
    }
  }
  const earlyCandidates: EarlyChapterDoc[] = [...earlyByChapter.values()];
  const retrievalQuery = [
    input.outlineText,
    input.authorNote ?? "",
    input.previousSummary ?? "",
    ...(input.extraRetrievalTerms ?? []),
    ...input.view.threads.slice(0, 6).map((t) => t.title),
  ]
    .filter(Boolean)
    .join("\n");
  const { hits: earlyHits, idfMap: queryIdf } = retrieveEarlyChaptersWithIdf(
    retrievalQuery,
    earlyCandidates,
    input.l5TopK ?? 3,
  );
  if (earlyHits.length > 0) {
    const header = "【远期章节定向检索】";
    const fitted = fitItemsByBudget(
      header,
      earlyHits,
      (hit) => {
        const excerpt = hit.doc.body
          ? `；命中片段：${extractMatchExcerpt(hit.doc.body, retrievalQuery, 140, queryIdf)}`
          : "";
        return `第${hit.doc.position}章（${hit.doc.chapter}）：${hit.doc.summary}${excerpt}`;
      },
      remaining,
    );
    if (fitted.lines.length > 0) {
      l5RetrievalBlock = makeBlock(
        "l5-retrieval",
        5,
        `${header}\n${fitted.lines.join("\n")}`,
        false,
        "早期章节 BM25 + 伏笔实体关键词窗口检索",
        { kind: "retrieval", ref: "chapters" },
      );
      remaining = Math.max(0, remaining - l5RetrievalBlock.tokens);
    }
    if (fitted.dropped > 0) {
      omitted.push({ id: "l5-retrieval", why: `超出剩余预算，裁剪 ${fitted.dropped} 条早期检索` });
    }
  }

  // 8. Dynamic L0 next-chapter lookahead guard
  let l0LookaheadBlock: ContextBlock | undefined;
  if (input.purpose !== "draft" && input.bookPlan?.nextChapter) {
    const next = input.bookPlan.nextChapter;
    const lookText = [
      "【下章衔接预览（仅供本章末尾铺垫与边界把控，严禁提前剧透或抢写下章剧情）】",
      `- 下章（第${next.chapter}章《${next.title}》）目标：${next.goal}`,
      next.conflict ? `- 即将引爆冲突：${next.conflict}` : "",
      next.hook ? `- 下章收束钩子：${next.hook}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const candidate = makeBlock("l0-lookahead", 0, lookText, false, "下章章纲防抢戏/自然衔接预览", {
      kind: "outline",
      ref: `next:${next.chapter}`,
    });
    if (candidate.tokens <= remaining) {
      l0LookaheadBlock = candidate;
    } else {
      omitted.push({ id: "l0-lookahead", why: "超出剩余预算，省略下章衔接预览" });
    }
  }

  const prefix: ContextBlock[] = [l6StaticCore, planArc.block, l6MacroCardsBlock].filter(
    (b): b is ContextBlock => b !== undefined,
  );
  const suffix: ContextBlock[] = [
    l5RetrievalBlock,
    l4RecentBlock,
    l2EntitiesBlock,
    l2CraftBlock,
    l3Block,
    l1Block,
    l0LookaheadBlock,
    l0Block,
  ].filter((b): b is ContextBlock => b !== undefined);

  const prefixTokens = prefix.reduce((sum, b) => sum + b.tokens, 0);
  const suffixTokens = suffix.reduce((sum, b) => sum + b.tokens, 0);
  const estimate = prefixTokens + suffixTokens;

  const overdueForeshadowing = findOverdueForeshadowing(input.view.threads, input.position);
  const coldStart = (input.bible.style.voiceSamples ?? []).filter((s) => s.trim()).length === 0;

  input.onIncludedCards?.(includedCardIds);
  if (input.onDiagnostics) {
    input.onDiagnostics({
      budget: input.budget,
      estimate,
      prefixTokens,
      suffixTokens,
      utilization: input.budget > 0 ? Number((estimate / input.budget).toFixed(3)) : 0,
      layers: [
        ...prefix.map((b) => toLayerDiagnostic(b, "prefix")),
        ...suffix.map((b) => toLayerDiagnostic(b, "suffix")),
      ],
      omitted,
      matchedEntities: input.hits.map((h) => ({
        id: h.entity.id,
        name: h.entity.name,
        kind: h.entity.kind,
        count: h.count,
        related: Boolean(h.related),
        ...(h.relationReason ? { relationReason: h.relationReason } : {}),
        lockedCount: h.entity.locked.length,
      })),
      activeThreadCount: input.view.threads.length,
      knowledgeCount: input.view.knowledge.length,
      rollupCount: planArc.rollupCount,
      appliedCardIds: includedCardIds,
      ...(input.outlineSource ? { outlineSource: input.outlineSource } : {}),
      hasLookahead: Boolean(l0LookaheadBlock),
      ...(input.voiceBaseline !== undefined ? { voiceBaseline: input.voiceBaseline } : {}),
      overdueForeshadowing,
      ...(input.compileWarnings ? { warnings: input.compileWarnings } : {}),
      degraded: actProseRes.degraded,
      includedChapters: actProseRes.includedChapters,
      summarizedChapters: actProseRes.summarizedChapters,
      coldStart,
    });
  }

  return { prefix, suffix, omitted, estimate };
}

export function buildChapterContextWithDiagnostics(input: ChapterContextInput): {
  packet: ContextPacket;
  diagnostics: ContextDiagnostics;
} {
  let captured: ContextDiagnostics | undefined;
  const packet = buildChapterContext({
    ...input,
    onDiagnostics: (diag) => {
      captured = diag;
      input.onDiagnostics?.(diag);
    },
  });
  return {
    packet,
    diagnostics: captured ?? {
      budget: input.budget,
      estimate: packet.estimate,
      prefixTokens: packet.prefix.reduce((s, b) => s + b.tokens, 0),
      suffixTokens: packet.suffix.reduce((s, b) => s + b.tokens, 0),
      utilization: 0,
      layers: [],
      omitted: packet.omitted,
      matchedEntities: [],
      activeThreadCount: input.view.threads.length,
      knowledgeCount: input.view.knowledge.length,
      rollupCount: 0,
      appliedCardIds: [],
      hasLookahead: false,
    },
  };
}
