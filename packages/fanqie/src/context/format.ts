import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextBlock } from "@zhizhang/core/agent";
import type { ChapterRecord, EntityHit, MemoryRollup, StateEntry } from "../bible/types.js";
import type { BookPace } from "../domain/pace.js";
import type { OverdueForeshadowing, VoiceBaselineCard } from "../domain/voice-baseline.js";
import type { ContextCompileWarnings } from "./l0-lint.js";

export type PreviousTextMode = { kind: "full"; maxChars: number } | { kind: "tail"; chars: number };

export interface BookPlanContext {
  title?: string;
  genre?: string;
  pace?: BookPace;
  writing?: import("../domain/writing-profile.js").WritingProfile;
  readerPromise?: string;
  promiseSource?: string;
  coreConflict?: string;
  currentVolume?: {
    volume: number;
    title: string;
    summary: string;
    entryCondition?: string;
    exitGoal?: string;
  };
  currentAct?: {
    id: string;
    title: string;
    summary: string;
    startChapter: number;
    endChapter: number;
    climax?: string;
    hookTrigger?: string;
    antagonistAgenda?: string;
    focalMinorCast?: string;
    stateLockIn?: string;
    stateLockOut?: string;
    progressText?: string;
  };
  nextChapter?: {
    chapter: number;
    title: string;
    goal: string;
    conflict: string;
    hook: string;
  };
}

export interface ReferenceCardContext {
  id: string;
  title: string;
  category: string;
  pattern: string;
  usage: string;
  scope?: "work" | "chapter";
  layer?: "book" | "arc" | "unit" | "chapter" | "scene" | "line";
  dimension?: "structure" | "character" | "rhythm" | "hook" | "prose" | "commercial";
  emotionArc?: string;
  steps?: string[];
  transfer?: string;
  mustNotCopy?: string[];
  failWhen?: string;
  bannedDiction?: string[];
}

export interface ContextLayerDiagnostic {
  id: string;
  layer: ContextBlock["layer"];
  zone: "prefix" | "suffix";
  tokens: number;
  required: boolean;
  reason: string;
  preview: string;
}

export interface ContextDiagnostics {
  overBy?: number;
  canStage?: boolean;
  blockers?: string[];
  promiseSource?: string;
  budget: number;
  estimate: number;
  prefixTokens: number;
  suffixTokens: number;
  utilization: number;
  layers: ContextLayerDiagnostic[];
  omitted: { id: string; why: string }[];
  matchedEntities: Array<{
    id: string;
    name: string;
    kind: string;
    count: number;
    related: boolean;
    relationReason?: string;
    lockedCount: number;
  }>;
  activeThreadCount: number;
  knowledgeCount: number;
  rollupCount: number;
  appliedCardIds: string[];
  outlineSource?: "chapter-override" | "book-outline" | "none";
  hasLookahead: boolean;
  voiceBaseline?: VoiceBaselineCard | null;
  overdueForeshadowing?: OverdueForeshadowing[];
  warnings?: ContextCompileWarnings;
  degraded?: boolean;
  includedChapters?: string[];
  summarizedChapters?: string[];
  coldStart?: boolean;
}

export function formatReferenceCard(c: ReferenceCardContext): string {
  const tags = [c.layer, c.dimension, c.category].filter(Boolean).join("/");
  const lines = [`- [${tags}] ${c.title}：${c.pattern}`];
  if (c.emotionArc) lines.push(`  情绪曲线：${c.emotionArc}`);
  if (c.steps && c.steps.length > 0) lines.push(`  实操步骤：${c.steps.join(" → ")}`);
  if (c.transfer) lines.push(`  迁移重造：${c.transfer}`);
  if (c.mustNotCopy && c.mustNotCopy.length > 0) {
    lines.push(`  严禁照搬：${c.mustNotCopy.join("；")}`);
  }
  if (c.bannedDiction && c.bannedDiction.length > 0) {
    lines.push(`  避坑套话：${c.bannedDiction.join("；")}`);
  }
  if (c.failWhen) lines.push(`  失效边界：${c.failWhen}`);
  lines.push(`  用法：${c.usage}`);
  return lines.join("\n");
}

export function formatHandoffNatural(
  handoff: ChapterRecord["handoff"],
  hook?: string,
  emotion?: string,
): string {
  const lines: string[] = [];
  if (handoff.ending.trim()) lines.push(`- 现场定格：${handoff.ending.trim()}`);
  const posEntries = Object.entries(handoff.positions).filter(
    ([k, v]) => k.trim().length > 0 && v.trim().length > 0,
  );
  if (posEntries.length > 0) {
    lines.push(`- 人物位置：${posEntries.map(([k, v]) => `${k}（${v}）`).join("；")}`);
  }
  if (handoff.carried.length > 0) {
    lines.push(`- 随身物/线索：${handoff.carried.join("、")}`);
  }
  if (handoff.openQuestions.length > 0) {
    lines.push(`- 悬而未决：${handoff.openQuestions.join("；")}`);
  }
  if (hook?.trim()) lines.push(`- 上章钩子：${hook.trim()}`);
  if (emotion?.trim()) lines.push(`- 情绪落点：${emotion.trim()}`);
  return lines.join("\n");
}

export function formatEntityLine(hit: EntityHit, states: readonly StateEntry[]): string {
  const entityStates = states
    .filter((s) => s.entity === hit.entity.id)
    .map((s) => `${s.field}=${s.value}${s.status === "planned" ? "（待确认）" : ""}`)
    .join("；");
  const tag = hit.related && hit.relationReason ? ` [${hit.relationReason}]` : "";
  const locks = hit.entity.locked.length > 0 ? `；【铁律：${hit.entity.locked.join("；")}】` : "";
  const voice = hit.entity.voiceAnchor?.trim() ? `；声线：${hit.entity.voiceAnchor.trim()}` : "";
  const statePart = entityStates ? `；当前状态：${entityStates}` : "";
  return `- ${hit.entity.name}（${hit.entity.kind}）${tag}：${hit.entity.summary}${voice}${locks}${statePart}`;
}

export function formatRollupLine(rollup: MemoryRollup): string {
  const scopeLabel = rollup.scope === "volume" ? "卷摘要" : "幕摘要";
  const turns = rollup.keyTurns.length > 0 ? `；关键转折：${rollup.keyTurns.join("、")}` : "";
  const threads =
    rollup.openThreads.length > 0 ? `；遗留线索：${rollup.openThreads.join("、")}` : "";
  return `- [${scopeLabel}] 第${rollup.startChapter}-${rollup.endChapter}章「${rollup.title}」：${rollup.summary}${turns}${threads}`;
}

export function isCraftCard(card: ReferenceCardContext): boolean {
  if (card.scope === "chapter") return true;
  return card.layer === "scene" || card.layer === "chapter" || card.layer === "line";
}

export function fitItemsByBudget<T>(
  header: string,
  items: readonly T[],
  format: (item: T) => string,
  budget: number,
): { kept: T[]; lines: string[]; dropped: number } {
  const kept: T[] = [];
  const lines: string[] = [];
  let dropped = 0;
  let used = estimateTokensRaw(`${header}\n`);
  for (const item of items) {
    const line = format(item);
    const lineTokens = estimateTokensRaw(lines.length > 0 ? `\n${line}` : line);
    if (used + lineTokens <= budget) {
      kept.push(item);
      lines.push(line);
      used += lineTokens;
    } else {
      dropped += 1;
    }
  }
  return { kept, lines, dropped };
}

export function makeBlock(
  id: string,
  layer: ContextBlock["layer"],
  text: string,
  required: boolean,
  reason: string,
  source: ContextBlock["source"],
): ContextBlock {
  return {
    id,
    layer,
    text,
    required,
    tokens: estimateTokensRaw(text),
    reason,
    source,
  };
}
