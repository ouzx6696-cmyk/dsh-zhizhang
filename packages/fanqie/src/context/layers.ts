import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextBlock } from "@zhizhang/core/agent";
import type { Bible, BibleView, EntityHit } from "../bible/types.js";
import { hotStateAsOf } from "../bible/view.js";
import { describeWritingProfile } from "../domain/writing-profile.js";
import { PACE_LABELS } from "../domain/pace.js";
import { RHYTHM_INTENT_LABELS, type ChapterRhythmIntent } from "../domain/plan-fields.js";
import { countHan } from "../domain/rules.js";
import {
  findOverdueForeshadowing,
  formatVoiceBaseline,
  type OverdueForeshadowing,
  type VoiceBaselineCard,
} from "../domain/voice-baseline.js";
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
import { extractMeaningfulTail, type ContextCompileWarnings } from "./l0-lint.js";
import { selectL3Knowledge, selectL3Threads } from "./l3-rank.js";
import type { EarlyChapterDoc } from "./retrieval.js";

export type ContextPurpose = "draft" | "review" | "revise" | "plan";

export interface ActProseChapter {
  chapterId: string;
  position: number;
  title: string;
  body: string;
  hanCount?: number;
}

export interface ChapterContextInput {
  /** 已确认的幕/卷结算摘要（序列快照），仅纳入本章之前的记录。 */
  archives?: Array<{
    scope: "act" | "volume";
    startChapter: number;
    endChapter: number;
    summary: string;
    revision: string;
  }>;
  chapterId: string;
  position: number;
  purpose?: ContextPurpose;
  rhythmIntent?: ChapterRhythmIntent;
  outlineText: string;
  outlineSource?: "chapter-override" | "book-outline" | "none";
  authorNote?: string;
  continuation?: boolean;
  checkpoint?: string;
  brief?: {
    goal?: string;
    agreedBeats?: string[];
    mustKeepQuotes?: string[];
    avoidPatterns?: string[];
  };
  previousBody?: string;
  previousHandoff?: string;
  previousSummary?: string;
  /** 本幕先序连续正文（从幕首起至上一章）；启用后按预算从幕首逐章渐进降级为正文末段摘录。 */
  actChapters?: ActProseChapter[];
  maxActHan?: number;
  noProse?: boolean;
  /** 近 10 章声线基准卡（满 10 章且 >=3000 汉字时注入 L0 作漂移对照）。 */
  voiceBaseline?: VoiceBaselineCard | null;
  /** 装包 L0 体检、悬空引用与逾期伏笔告警。 */
  compileWarnings?: ContextCompileWarnings;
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
    const writing = describeWritingProfile(input.bookPlan.writing);
    if (writing) cardLines.push("【本书创作基因】\n" + writing);
    if (input.bookPlan.title) cardLines.push(`书名：${input.bookPlan.title}`);
    const meta = [
      input.bookPlan.genre ? `题材：${input.bookPlan.genre}` : "",
      input.bookPlan.pace && !input.bookPlan.writing?.pace
        ? `节奏：${PACE_LABELS[input.bookPlan.pace]}`
        : "",
    ]
      .filter(Boolean)
      .join(" | ");
    if (meta) cardLines.push(meta);
    if (input.bookPlan.readerPromise) {
      const source = input.bookPlan.promiseSource;
      const label =
        source && source !== "readerPromise" ? "（据" + source + "暂拟，作者要求优先）" : "";
      cardLines.push("读者承诺：" + input.bookPlan.readerPromise + label);
    }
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
  if ((style?.conversionLocks ?? []).length > 0) {
    styleLines.push(
      `唯一数值/换算锁：\n${(style.conversionLocks ?? []).map((c) => `- ${c}`).join("\n")}`,
    );
  }
  const samples = (style?.voiceSamples ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((s) => (s.length > 320 ? `${s.slice(0, 320)}…` : s));
  if (samples.length > 0) {
    const lockNote =
      samples.length >= 2
        ? "本书原生品味样段已锁定（只对齐本书原声，严禁再读取外部流派范例）："
        : "本书原生品味样段（校准活人语感，不照搬）：";
    styleLines.push(`${lockNote}\n${samples.map((s) => `> ${s}`).join("\n")}`);
  }
  if (styleLines.length > 0) sections.push(`【叙事风格与文风锚点】\n${styleLines.join("\n")}`);
  if (input.voiceBaseline) {
    sections.push(
      `【声线基准（近${input.voiceBaseline.windowChapters}章实测）】\n> ${formatVoiceBaseline(input.voiceBaseline)}（近章漂移对照；固定创作基因与原生样段优先）`,
    );
  }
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
  if (vol && input.purpose !== "draft") {
    arcLines.push(`当前卷：第${vol.volume}卷「${vol.title}」——${vol.summary}`);
    if (vol.entryCondition) arcLines.push(`- 卷入口：${vol.entryCondition}`);
    if (vol.exitGoal) arcLines.push(`- 卷终目标：${vol.exitGoal}`);
  } else if (vol) {
    arcLines.push(`当前卷：第${vol.volume}卷「${vol.title}」`);
  }
  if (act) {
    arcLines.push(
      `当前幕承重墙：「${act.title}」第${act.startChapter}-${act.endChapter}章：${act.summary}`,
    );
    if (act.hookTrigger) arcLines.push(`- 入局诱因：${act.hookTrigger}`);
    if (act.antagonistAgenda) arcLines.push(`- 对手私利算盘：${act.antagonistAgenda}`);
    if (act.focalMinorCast) arcLines.push(`- 具名小人物落点：${act.focalMinorCast}`);
    if (act.climax) arcLines.push(`- 本幕高潮目标：${act.climax}`);
    if (act.stateLockIn || act.stateLockOut) {
      arcLines.push(
        `- 状态边界（幕末为预期，尚未发生）：幕初「${act.stateLockIn || "承接上幕"}」→ 幕末「${act.stateLockOut || "待锁"}」`,
      );
    }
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
    const used = parts.length > 0 ? estimateTokensRaw(parts.join("\n\n")) + 4 : 0;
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

  const priorArchives = (input.archives ?? []).filter(
    (archive) => archive.endChapter < input.position,
  );
  if (priorArchives.length > 0) {
    const used = parts.length > 0 ? estimateTokensRaw(parts.join("\n\n")) + 4 : 0;
    const header = "【已结算幕/卷交接】";
    const newestFirst = [...priorArchives].sort(
      (a, b) => b.endChapter - a.endChapter || b.startChapter - a.startChapter,
    );
    const fitted = fitItemsByBudget(
      header,
      newestFirst,
      (archive) => {
        const label = archive.scope === "act" ? "幕结算" : "卷结算";
        const summary = archive.summary.replace(/\s+/g, " ").trim();
        return `- [${label}] 第${archive.startChapter}-${archive.endChapter}章：${
          summary.length > 260 ? `${summary.slice(0, 260)}…` : summary
        }`;
      },
      Math.max(0, budget - used),
    );
    if (fitted.kept.length > 0) {
      const chronological = [...fitted.kept]
        .sort((a, b) => a.startChapter - b.startChapter || a.endChapter - b.endChapter)
        .map((archive) => {
          const label = archive.scope === "act" ? "幕结算" : "卷结算";
          const summary = archive.summary.replace(/\s+/g, " ").trim();
          return `- [${label}] 第${archive.startChapter}-${archive.endChapter}章：${
            summary.length > 260 ? `${summary.slice(0, 260)}…` : summary
          }`;
        });
      parts.push(`${header}\n${chronological.join("\n")}`);
    }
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
  if (input.rhythmIntent) {
    coordParts.push(
      `戏剧呼吸：${RHYTHM_INTENT_LABELS[input.rhythmIntent]}（章长服从戏剧，不硬凑均质字数）`,
    );
  }
  if (input.purpose === "draft")
    coordParts.push(
      input.continuation
        ? "半章续写：从锁定前缀的断点接写，不重开第一屏"
        : input.position === 1
          ? "首章起笔：从人物此刻在做的事入场，读 opening.md，只写本次范围"
          : "续写：接住上章实际结果，沿用已采用稿的声音",
    );
  const noteBlock = input.authorNote
    ? `\n\n【本章作者要求与临时技法（仅本次有效）】\n${input.authorNote}`
    : "";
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
  if (input.brief?.avoidPatterns?.length && input.purpose !== "draft") {
    briefParts.push(`本轮规避：${input.brief.avoidPatterns.join("；")}`);
  }
  const briefBlock = briefParts.length ? `\n\n【写作任务单】\n${briefParts.join("\n")}` : "";
  const hot = hotStateAsOf(input.bible, input.position);
  const hotLines: string[] = [];
  if (hot) {
    if (hot.storyClock) hotLines.push(`- 时刻天色：${hot.storyClock}`);
    if (hot.timeJumpWarning) {
      hotLines.push(`- 【跨多日跳跃警示】${hot.timeJumpWarning}（严禁误用"昨天/昨晚/前天"）`);
    }
    if (hot.freezeFrame) hotLines.push(`- 上章末定格帧：${hot.freezeFrame}`);
    if (hot.presentCast.length) hotLines.push(`- 在场随行：${hot.presentCast.join("、")}`);
    if (hot.awayCast.length) hotLines.push(`- 留守/异地（禁瞬移）：${hot.awayCast.join("、")}`);
    if (hot.resourceLedger.length) {
      hotLines.push(
        `- 核心数值余量：${hot.resourceLedger.map((r) => `${r.name}=${r.value}${r.rule ? `(${r.rule})` : ""}`).join("；")}`,
      );
    }
    if (hot.recentHookCadence.length) {
      hotLines.push(`- 近3章爽点/钩子轮换（防腻）：${hot.recentHookCadence.join(" → ")}`);
    }
  }
  const hotBlock = hotLines.length
    ? `\n\n【单一动态热态账（截至第${hot?.asOfChapter}章）】\n${hotLines.join("\n")}`
    : "";
  return makeBlock(
    "l0-task",
    0,
    (input.checkpoint ? input.checkpoint + "\n\n" : "") +
      `【本章坐标】${coordParts.join(" / ")}${hotBlock}\n\n【本章章纲】\n${input.outlineText}${noteBlock}${briefBlock}`,
    true,
    "本章任务目标、单一热态账与写作任务单",
    { kind: "outline", ref: input.chapterId },
  );
}

export function buildL3Block(input: ChapterContextInput): ContextBlock | undefined {
  const l3Parts: string[] = [];
  const knowledge = selectL3Knowledge(input);
  if (knowledge.length > 0) {
    l3Parts.push(
      "【四层知情边界（严禁角色开天眼或无凭仗强行认罪）】\n" +
        knowledge
          .map((k) => {
            const readerTag =
              k.readerSeen === true ? "｜读者已见" : k.readerSeen === false ? "｜读者未见" : "";
            const evTag = k.provableEvidence ? `｜可核验凭仗：${k.provableEvidence}` : "";
            return `- ${k.holder} 对「${k.fact}」：${k.level}${readerTag}${evTag}`;
          })
          .join("\n"),
    );
  }
  const threads = selectL3Threads(input);
  const overdue: OverdueForeshadowing[] = findOverdueForeshadowing(
    input.view.threads,
    input.position,
  );
  if (overdue.length > 0) {
    l3Parts.push(
      "【逾期未收伏笔提醒（规划回收章已过，请核实是否在本章推进或回构盘调整）】\n" +
        overdue.map((o) => `- ${o.message}`).join("\n"),
    );
  }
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

export interface ActProseBuildResult {
  block?: ContextBlock;
  degraded: boolean;
  includedChapters: string[];
  summarizedChapters: string[];
}

/**
 * 构建 l1-continuity（层 1）本幕连续正文：按 maxActHan 与 token 预算从幕首逐章渐进降级为「正文末段摘录」，
 * 绝不以旧纲覆盖既成事实，且有正文时至少保留最近 1 章完整或尾段。
 */
export function buildActProseBlockWithQuota(
  input: ChapterContextInput,
  baseRequiredTokens: number,
  omitted: { id: string; why: string }[],
): ActProseBuildResult {
  const actChapters = input.actChapters;
  if (!actChapters || actChapters.length === 0) {
    const fallback = buildL1BlockWithQuota(input, baseRequiredTokens, omitted);
    return {
      block: fallback,
      degraded: false,
      includedChapters: fallback && input.position > 1 ? [`pos:${input.position - 1}`] : [],
      summarizedChapters: [],
    };
  }

  const ordered = [...actChapters].sort((a, b) => a.position - b.position);
  const items = ordered.map((ch) => ({
    ...ch,
    han: ch.hanCount ?? countHan(ch.body),
    formatted: `# 第${ch.position}章 ${ch.title}\n\n${ch.body.trim()}`,
  }));

  const hardAvailable = Math.max(0, input.budget - baseRequiredTokens);
  const softQuota = input.budget >= 1200 ? Math.floor(input.budget * 0.48) : hardAvailable;
  const targetBudget = Math.min(hardAvailable, softQuota);
  const maxActHan = input.maxActHan ?? 24_000;

  if (input.noProse) {
    const manifestLines = items.map(
      (c) => `- ${c.chapterId}（第${c.position}章 ${c.title}，${c.han} 汉字）`,
    );
    const text = `【本幕已写正文清单（纯结构模式，按需 chapter_read 实读）】\n${manifestLines.join("\n")}`;
    return {
      block: makeBlock("l1-continuity", 1, text, false, "本幕正文清单（noProse）", {
        kind: "chapter",
        ref: `act:${items[0]?.chapterId ?? "start"}-${items.at(-1)?.chapterId ?? "end"}`,
      }),
      degraded: false,
      includedChapters: items.map((c) => c.chapterId),
      summarizedChapters: [],
    };
  }

  const kept = [...items];
  const dropped: typeof items = [];
  let degraded = false;

  const overBudget = (list: typeof items): boolean => {
    const totalHan = list.reduce((s, c) => s + c.han, 0);
    if (totalHan > maxActHan) return true;
    const est = list.reduce((s, c) => s + estimateTokensRaw(c.formatted), 0);
    return est > targetBudget;
  };

  while (kept.length > 1 && overBudget(kept)) {
    degraded = true;
    const earliest = kept.shift();
    if (earliest) dropped.push(earliest);
  }

  const summaryLines = dropped.map((c) => {
    const tail = extractMeaningfulTail(c.body, 80);
    return `- ${c.chapterId} ${c.title}（${c.han} 汉字）｜正文末段（非完整事实摘要）：${tail}`;
  });
  const summarySection =
    summaryLines.length > 0
      ? `【本幕前段已渐进降级摘录（超预算）】\n${summaryLines.join("\n")}`
      : "";

  const proseSection = kept.map((c) => c.formatted).join("\n\n");
  const handoffParts = [
    input.previousSummary ? `【前章摘要】\n${input.previousSummary}` : "",
    input.previousHandoff ? `【章末交接】\n${input.previousHandoff}` : "",
    summarySection,
    proseSection ? `【本幕连续正文】\n${proseSection}` : "",
  ].filter(Boolean);

  const block =
    handoffParts.length > 0
      ? makeBlock("l1-continuity", 1, handoffParts.join("\n\n"), true, "本幕连续正文与前章交接", {
          kind: "chapter",
          ref: `act:${kept[0]?.chapterId ?? "start"}-${kept.at(-1)?.chapterId ?? "end"}`,
        })
      : undefined;

  if (block && block.tokens > hardAvailable) {
    // Last single chapter still exceeds budget: fall back to sentence-snapped tail on latest chapter
    const fallback = buildL1BlockWithQuota(
      { ...input, previousBody: kept.at(-1)?.body ?? input.previousBody },
      baseRequiredTokens,
      omitted,
    );
    const latest = kept.at(-1);
    omitted.push({
      id: "l1-continuity:act-degrade",
      why: "章群超出预算，完整章节未纳入；请按需读取原稿。",
    });
    return {
      block: fallback,
      degraded: true,
      includedChapters: [],
      summarizedChapters: fallback && latest ? [latest.chapterId] : [],
    };
  } else if (dropped.length > 0) {
    omitted.push({
      id: "l1-continuity:act-degrade",
      why: `本幕正文超预算，已从幕首渐进降级 ${dropped.length} 章为正文末段摘录`,
    });
  }

  return {
    block,
    degraded,
    includedChapters: kept.map((c) => c.chapterId),
    summarizedChapters: dropped.map((c) => c.chapterId),
  };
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
      const probe = (lo + hi) >> 1;
      let mid = probe;
      const startIdx = origLen - mid;
      const code = startIdx > 0 && startIdx < origLen ? prevText.charCodeAt(startIdx) : 0;
      if (code >= 0xdc00 && code <= 0xdfff) mid -= 1;
      const rawTail = mid > 0 ? prevText.slice(origLen - mid) : "";
      const candidateTail = rawTail ? snapTailStartToSentence(rawTail) : "";
      const candidateBlock = makeL1(candidateTail);
      if (!candidateBlock || candidateBlock.tokens <= targetL1Budget) {
        bestTail = candidateTail;
        bestBlock = candidateBlock;
        lo = probe + 1;
      } else {
        hi = probe - 1;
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
