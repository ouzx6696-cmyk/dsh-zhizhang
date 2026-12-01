import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextBlock } from "@zhizhang/core/pipeline";
import type { Bible, BibleView, EntityHit } from "../bible/types.js";
import type { BookPace } from "../domain/pace.js";
import {
  fitItemsByBudget,
  formatRollupLine,
  makeBlock,
  type BookPlanContext,
  type ContextDiagnostics,
  type ContextLayerDiagnostic,
  type PreviousTextMode,
  type ReferenceCardContext,
} from "./format.js";
import { selectL3Knowledge, selectL3Threads } from "./l3-rank.js";
import type { EarlyChapterDoc } from "./retrieval.js";

export interface ChapterContextInput {
  chapterId: string;
  position: number;
  outlineText: string;
  outlineSource?: "chapter-override" | "book-outline" | "none";
  authorNote?: string;
  brief?: {
    goal?: string;
    agreedBeats?: string[];
    mustKeepQuotes?: string[];
    avoidPatterns?: string[];
  };
  previousBody?: string;
  previousHandoff?: string;
  previousSummary?: string;
  bible: Bible;
  view: BibleView;
  hits: EntityHit[];
  recentSummaries: { position: number; summary: string }[];
  earlyChapters?: EarlyChapterDoc[];
  extraRetrievalTerms?: string[];
  l5TopK?: number;
  bookPlan?: BookPlanContext;
  referenceCards?: ReferenceCardContext[];
  budget: number;
  previousTextMode: PreviousTextMode;
  onIncludedCards?: (ids: string[]) => void;
  onDiagnostics?: (diagnostics: ContextDiagnostics) => void;
}

const PACE_LABELS: Record<BookPace, string> = {
  fast: "快节奏",
  steady: "稳步推进",
  slow: "慢热铺陈",
  layered: "叠档节奏",
};

function snapTailStartToSentence(text: string): string {
  const limit = Math.min(text.length, 120);
  const para = text.indexOf("\n\n");
  if (para >= 0 && para + 2 < limit && text.length - (para + 2) >= Math.floor(text.length * 0.6)) {
    return text.slice(para + 2).trimStart();
  }
  const match = /[。！？…」”\n]/.exec(text.slice(0, limit));
  if (match && match.index >= 0) {
    const nextIdx = match.index + 1;
    if (nextIdx < text.length && text.length - nextIdx >= Math.floor(text.length * 0.6)) {
      return text.slice(nextIdx).trimStart();
    }
  }
  return text;
}

export function buildStaticCoreText(input: ChapterContextInput): string {
  const sections: string[] = [];
  if (input.bookPlan) {
    const cardLines: string[] = [];
    if (input.bookPlan.title) cardLines.push(`书名：${input.bookPlan.title}`);
    const meta = [
      input.bookPlan.genre ? `题材：${input.bookPlan.genre}` : "",
      input.bookPlan.pace ? `节奏：${PACE_LABELS[input.bookPlan.pace]}` : "",
    ]
      .filter(Boolean)
      .join(" | ");
    if (meta) cardLines.push(meta);
    if (input.bookPlan.readerPromise) cardLines.push(`读者承诺：${input.bookPlan.readerPromise}`);
    if (input.bookPlan.coreConflict) cardLines.push(`主线冲突：${input.bookPlan.coreConflict}`);
    if (cardLines.length > 0) sections.push(`【全书核心定位】\n${cardLines.join("\n")}`);
  }

  const globalEntities = input.view.entities.filter((e) => e.global || e.kind === "rule");
  const globalLocks: string[] = [];
  for (const entity of globalEntities) {
    for (const rule of entity.locked) {
      if (rule.trim()) globalLocks.push(`- [${entity.name}] ${rule.trim()}`);
    }
  }
  if (globalLocks.length > 0) {
    sections.push(`【全书铁律（不可违背）】\n${globalLocks.join("\n")}`);
  }

  const style = input.bible.style;
  const styleLines: string[] = [];
  if (style?.contract?.trim()) {
    styleLines.push(`风格契约：${style.contract.trim()}`);
  }
  if ((style?.rules ?? []).length > 0) {
    styleLines.push(
      `个人规则：\n${(style.rules ?? []).map((r) => `- ${r.condition} -> ${r.change}`).join("\n")}`,
    );
  }
  const samples = (style?.voiceSamples ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => (s.length > 180 ? `${s.slice(0, 180)}…` : s));
  if (samples.length > 0) {
    styleLines.push(`文风样句（学习语感，不照搬）：\n${samples.map((s) => `> ${s}`).join("\n")}`);
  }
  if (styleLines.length > 0) sections.push(`【叙事风格与文风锚点】\n${styleLines.join("\n")}`);
  return sections.join("\n\n");
}

export function buildPlanArcBlock(
  input: ChapterContextInput,
  budget: number,
): { block?: ContextBlock; rollupCount: number; droppedRollups: number } {
  const parts: string[] = [];
  const vol = input.bookPlan?.currentVolume;
  const act = input.bookPlan?.currentAct;
  const arcLines: string[] = [];
  if (vol) {
    arcLines.push(`当前卷：第${vol.volume}卷「${vol.title}」——${vol.summary}`);
    if (vol.entryCondition) arcLines.push(`- 卷入口：${vol.entryCondition}`);
    if (vol.exitGoal) arcLines.push(`- 卷终目标：${vol.exitGoal}`);
  }
  if (act) {
    arcLines.push(
      `当前幕：「${act.title}」第${act.startChapter}-${act.endChapter}章：${act.summary}`,
    );
    if (act.climax) arcLines.push(`- 本幕高潮目标：${act.climax}`);
  }
  if (arcLines.length > 0) {
    const arcText = `【卷/幕结构坐标】\n${arcLines.join("\n")}`;
    if (estimateTokensRaw(arcText) <= budget) {
      parts.push(arcText);
    }
  }

  const rollups = input.view.rollups ?? [];
  let rollupCount = 0;
  let droppedRollups = 0;
  if (rollups.length > 0) {
    const used = parts.length > 0 ? estimateTokensRaw(parts[0]) + 4 : 0;
    const header = "【已完成阶段记忆摘要】";
    const newestFirst = [...rollups].sort(
      (a, b) => b.endChapter - a.endChapter || b.startChapter - a.startChapter,
    );
    const fitted = fitItemsByBudget(
      header,
      newestFirst,
      formatRollupLine,
      Math.max(0, budget - used),
    );
    if (fitted.kept.length > 0) {
      const chronological = [...fitted.kept]
        .sort((a, b) => a.startChapter - b.startChapter || a.endChapter - b.endChapter)
        .map(formatRollupLine);
      parts.push(`${header}\n${chronological.join("\n")}`);
      rollupCount = fitted.kept.length;
    }
    droppedRollups = fitted.dropped;
  }

  if (parts.length === 0) return { rollupCount: 0, droppedRollups };
  return {
    block: makeBlock("l6-plan-arc", 6, parts.join("\n\n"), false, "当前卷/幕结构与已完成阶段记忆", {
      kind: "plan",
      ref: act ? act.id : vol ? `vol-${vol.volume}` : "rollups",
    }),
    rollupCount,
    droppedRollups,
  };
}

export function buildL0TaskBlock(input: ChapterContextInput): ContextBlock {
  const coordParts: string[] = [`第 ${input.position} 章`];
  if (input.bookPlan?.currentVolume) {
    coordParts.push(
      `第${input.bookPlan.currentVolume.volume}卷「${input.bookPlan.currentVolume.title}」`,
    );
  }
  if (input.bookPlan?.currentAct) {
    const act = input.bookPlan.currentAct;
    coordParts.push(`幕「${act.title}」${act.progressText ? `(${act.progressText})` : ""}`);
  }
  const noteBlock = input.authorNote ? `\n\n【作者要求】\n${input.authorNote}` : "";
  const briefParts: string[] = [];
  if (input.brief?.goal) briefParts.push(`目标：${input.brief.goal}`);
  if (input.brief?.agreedBeats?.length) {
    briefParts.push(
      `确认节拍：\n${input.brief.agreedBeats.map((b, i) => `${i + 1}. ${b}`).join("\n")}`,
    );
  }
  if (input.brief?.mustKeepQuotes?.length) {
    briefParts.push(
      `必须保留原句：\n${input.brief.mustKeepQuotes.map((q) => `「${q}」`).join("\n")}`,
    );
  }
  if (input.brief?.avoidPatterns?.length) {
    briefParts.push(`本轮规避：${input.brief.avoidPatterns.join("；")}`);
  }
  const briefBlock = briefParts.length ? `\n\n【写作任务单】\n${briefParts.join("\n")}` : "";
  return makeBlock(
    "l0-task",
    0,
    `【本章坐标】${coordParts.join(" / ")}\n\n【本章章纲】\n${input.outlineText}${noteBlock}${briefBlock}`,
    true,
    "本章任务目标与写作任务单",
    { kind: "outline", ref: input.chapterId },
  );
}

export function buildL3Block(input: ChapterContextInput): ContextBlock | undefined {
  const l3Parts: string[] = [];
  const knowledge = selectL3Knowledge(input);
  if (knowledge.length > 0) {
    l3Parts.push(
      "【知情边界（严禁角色说出不知情事实）】\n" +
        knowledge.map((k) => `- ${k.holder} 对「${k.fact}」：${k.level}`).join("\n"),
    );
  }
  const threads = selectL3Threads(input);
  if (threads.length > 0) {
    l3Parts.push(
      "【有效伏笔/线索（到期项优先推进或回收）】\n" +
        threads
          .map((t) => {
            const dueTag =
              t.plannedPayoff !== undefined && t.plannedPayoff <= input.position
                ? "【到期优先】"
                : "";
            const planNote = t.plannedPayoff ? `，计划第${t.plannedPayoff}章兑现` : "";
            const lastBeat = t.beats.at(-1)?.note;
            return `- ${dueTag}${t.title}（第${t.opened}章埋设${planNote}${lastBeat ? `；近况：${lastBeat}` : ""}）`;
          })
          .join("\n"),
    );
  }
  return l3Parts.length > 0
    ? makeBlock("l3-constraints", 3, l3Parts.join("\n\n"), true, "知情与伏笔硬约束", {
        kind: "bible",
        ref: "constraints",
      })
    : undefined;
}

export function buildL1BlockWithQuota(
  input: ChapterContextInput,
  baseRequiredTokens: number,
  omitted: { id: string; why: string }[],
): ContextBlock | undefined {
  const maxPrevChars =
    input.previousTextMode.kind === "full"
      ? input.previousTextMode.maxChars
      : input.previousTextMode.chars;
  const slicedInitial = Boolean(input.previousBody && input.previousBody.length > maxPrevChars);
  const rawPrev = input.previousBody ? input.previousBody.slice(-maxPrevChars) : "";
  const prevText = slicedInitial ? snapTailStartToSentence(rawPrev) : rawPrev;

  const makeL1 = (text: string) => {
    const parts = [
      input.previousSummary ? `【前章摘要】\n${input.previousSummary}` : "",
      input.previousHandoff ? `【章末交接】\n${input.previousHandoff}` : "",
      text ? `【前文接续】\n${text}` : "",
    ].filter(Boolean);
    return parts.length > 0
      ? makeBlock("l1-continuity", 1, parts.join("\n\n"), true, "前章接续与前文", {
          kind: "chapter",
          ref: `pos:${Math.max(1, input.position - 1)}`,
        })
      : undefined;
  };

  let block = makeL1(prevText);
  if (!block) return undefined;

  const hardAvailable = Math.max(0, input.budget - baseRequiredTokens);
  const softQuota = input.budget >= 1000 ? Math.floor(input.budget * 0.42) : hardAvailable;
  const targetL1Budget = Math.min(hardAvailable, softQuota);
  if (block.tokens > targetL1Budget) {
    const origLen = prevText.length;
    const metaOnly = makeL1("");
    if (metaOnly && metaOnly.tokens > hardAvailable) {
      omitted.push({ id: "l1-continuity", why: "剩余预算极紧，省略前章接续以保必选任务与约束" });
      return undefined;
    }

    let lo = 0;
    let hi = origLen;
    let bestTail = "";
    let bestBlock: ContextBlock | undefined = metaOnly;
    while (lo <= hi) {
      let mid = (lo + hi) >> 1;
      let startIdx = origLen - mid;
      if (startIdx > 0 && startIdx < origLen) {
        const code = prevText.charCodeAt(startIdx);
        if (code >= 0xdc00 && code <= 0xdfff) {
          startIdx += 1;
          mid = origLen - startIdx;
        }
      }
      const rawTail = mid > 0 ? prevText.slice(origLen - mid) : "";
      const candidateTail = rawTail ? snapTailStartToSentence(rawTail) : "";
      const candidateBlock = makeL1(candidateTail);
      if (!candidateBlock || candidateBlock.tokens <= targetL1Budget) {
        bestTail = candidateTail;
        bestBlock = candidateBlock;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    block = bestBlock;
    if (!block || block.tokens > hardAvailable) {
      omitted.push({ id: "l1-continuity", why: "剩余预算极紧，省略前章接续以保必选任务与约束" });
      return undefined;
    }
    if (bestTail.length < origLen) {
      omitted.push({
        id: "l1-continuity:tail",
        why: "按分层配额收窄前文截取长度，保障设定与伏笔空间",
      });
    }
  }
  return block;
}

export function toLayerDiagnostic(
  block: ContextBlock,
  zone: "prefix" | "suffix",
): ContextLayerDiagnostic {
  const trimmed = block.text.replace(/\s+/g, " ").trim();
  return {
    id: block.id,
    layer: block.layer,
    zone,
    tokens: block.tokens,
    required: block.required,
    reason: block.reason,
    preview: trimmed.length > 160 ? `${trimmed.slice(0, 160)}…` : trimmed,
  };
}
