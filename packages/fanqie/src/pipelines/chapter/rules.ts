import { AppError } from "@zhizhang/core/errors";
import { parseJson } from "@zhizhang/core/schema";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import type { PreviousTextMode } from "../../context/builder.js";
import { countChineseWords } from "../../domain/chapter.js";
import { inspectChapterText } from "../../domain/inspect.js";
import type { BookPace } from "../../domain/pace.js";
import {
  DraftJsonSchema,
  type BeatsOutput,
  type DraftOutput,
  type GateReport,
  type ReviewIssue,
} from "./schemas.js";

const PLACEHOLDER_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "TODO", pattern: /\bTODO\b/i },
  { label: "TBD", pattern: /\bTBD\b/i },
  { label: "XXX", pattern: /\bXXX\b/i },
  { label: "待补占位", pattern: /【待[^】]{0,20}】|\[待[^\]]{0,20}\]/ },
  { label: "待续占位", pattern: /[（(](?:待补|待写|待完善|略写)[）)]/ },
];

const FORBIDDEN_HIT_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "终止符泄漏", pattern: /<<<END>>>/ },
  { label: "AI自述", pattern: /作为(?:一个)?(?:AI|人工智能|语言模型)/ },
  { label: "元提示泄漏", pattern: /^(?:以下是(?:修改后的)?正文|好的，为您)/m },
  { label: "未命名章号", pattern: /^第[X?]+章/m },
];

export interface ChapterRouteDirective {
  index: number;
  label: string;
  directive: string;
}

const CHAPTER_ROUTES: ReadonlyArray<ChapterRouteDirective> = [
  {
    index: 0,
    label: "快爽强压",
    directive:
      "路线 A（快爽强压）：尽快拉高当下阻力与筹码，让主角用核心手段干脆破局，重点写利害相关者的现场反应与实利落袋。",
  },
  {
    index: 1,
    label: "悬念暗线",
    directive:
      "路线 B（悬念暗线）：放慢关键试探回合，多用潜台词、信息差与微表情拉扯，把底牌或伏笔藏进细节，章末留强悬念接口。",
  },
  {
    index: 2,
    label: "奇招破局",
    directive:
      "路线 C（奇招破局）：避开常规正面硬刚，从规则缝隙、旧物或配角盲区切入，走出意料之外又合乎设定的反转破局。",
  },
];

/**
 * 轻快单轨为主，关键章（golden=true）开启差异化多方案：
 * - 普通章：全档位默认 1 稿直出
 * - 关键章：经济/标准档 2 路线，精品档 3 路线
 */
export function draftCountForGrade(
  grade: "economy" | "standard" | "premium",
  golden: boolean,
): number {
  if (!golden) return 1;
  return grade === "premium" ? 3 : 2;
}

export function routeForBranch(
  branchIndex: number | undefined,
  totalBranches: number,
): ChapterRouteDirective | undefined {
  if (totalBranches <= 1) return undefined;
  const idx = branchIndex ?? 0;
  return CHAPTER_ROUTES[idx % CHAPTER_ROUTES.length];
}

export function beatsFromBrief(agreedBeats: readonly string[]): BeatsOutput {
  return {
    scenes: agreedBeats.map((beat, idx) => ({
      title: `节拍 ${idx + 1}`,
      goal: beat,
      conflict: "按作者确认节拍推进现场冲突与回应",
    })),
  };
}

/**
 * 按档位与作品设置解析前文截断策略（D6）：
 * - full：全文上限 6000 字
 * - tail：末尾 1800 字
 * - auto：经济档末尾 1500 字（配交接卡）；标准/精品档全文上限 4000 字
 */
export function resolvePreviousTextMode(
  setting: "auto" | "full" | "tail",
  grade: "economy" | "standard" | "premium",
): PreviousTextMode {
  if (setting === "full") return { kind: "full", maxChars: 6000 };
  if (setting === "tail") return { kind: "tail", chars: 1800 };
  return grade === "economy" ? { kind: "tail", chars: 1500 } : { kind: "full", maxChars: 4000 };
}

export { countChineseWords };

export function parsePlainDraft(raw: string): DraftOutput {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      return parseJson(trimmed, DraftJsonSchema, "draft");
    } catch {
      // Fall through to plain text parsing
    }
  }
  const endIdx = raw.indexOf("<<<END>>>");
  if (endIdx === -1) {
    throw new AppError("model.output_invalid", "起稿输出缺少 <<<END>>> 终止符");
  }
  const content = raw.slice(0, endIdx).trim();
  const lines = content.split(/\r?\n/);
  const first = lines[0]?.trim() ?? "";
  if (!first.startsWith("#")) {
    throw new AppError("model.output_invalid", "起稿输出首行缺少 # 章名");
  }
  const title = first.replace(/^#+\s*/, "").trim();
  const body = lines.slice(1).join("\n").trim();
  if (!title || !body) {
    throw new AppError("model.output_invalid", "起稿输出标题或正文为空");
  }
  return { title, body };
}

export function gateDraft(
  draft: DraftOutput,
  opts: {
    targetWords?: number;
    minRatio?: number;
    maxRatio?: number;
    baselineWords?: number;
    pace?: BookPace;
  } = {},
): GateReport {
  const target = opts.targetWords ?? 3000;
  const minWords = Math.floor(target * (opts.minRatio ?? 0.5));
  const maxWords = Math.ceil(target * (opts.maxRatio ?? 1.8));
  const wordCount = countChineseWords(draft.body);
  const reasons: string[] = [];
  const hits: string[] = [];

  if (wordCount < minWords) {
    reasons.push(`篇幅不足：当前 ${wordCount} 字，低于下限 ${minWords} 字`);
  } else if (wordCount > maxWords) {
    reasons.push(`篇幅过长：当前 ${wordCount} 字，高于上限 ${maxWords} 字`);
  }

  if (opts.baselineWords !== undefined && opts.baselineWords > 0) {
    const addedWords = Math.max(0, wordCount - opts.baselineWords);
    const minAdded = Math.max(80, Math.min(300, Math.floor((target - opts.baselineWords) * 0.4)));
    if (addedWords < minAdded) {
      reasons.push(`续写新增篇幅不足：仅新增 ${addedWords} 字，低于下限 ${minAdded} 字`);
    }
  }

  for (const rule of PLACEHOLDER_PATTERNS) {
    if (rule.pattern.test(draft.body) || rule.pattern.test(draft.title)) {
      hits.push(`占位符:${rule.label}`);
      reasons.push(`存在未替换占位符（${rule.label}）`);
    }
  }

  for (const rule of FORBIDDEN_HIT_PATTERNS) {
    if (rule.pattern.test(draft.body)) {
      hits.push(`命中项:${rule.label}`);
      reasons.push(`命中禁区词条（${rule.label}）`);
    }
  }

  const inspected = inspectChapterText(draft.body, { pace: opts.pace });
  for (const issue of inspected.hardIssues) {
    if (issue.code === "empty") continue;
    const dupTodo = issue.code === "residue_todo" && /\b(?:TODO|TBD|XXX)\b/i.test(issue.label);
    const dupPlaceholder =
      issue.code === "residue_placeholder" && /【待|\[待/.test(issue.sample ?? "");
    if (dupTodo || dupPlaceholder) continue;
    hits.push(`机械:${issue.label}`);
    reasons.push(issue.detail);
  }
  const hints = inspected.softHints.map((h) => `${h.label}：${h.detail}`);

  return {
    passed: reasons.length === 0,
    wordCount,
    reasons,
    hits,
    metrics: inspected.metrics,
    ...(hints.length > 0 ? { hints } : {}),
  };
}

export function filterLocatedIssues(
  issues: ReviewIssue[],
  body: string,
): { value: ReviewIssue[]; notes: string[] } {
  if (issues.length === 0) return { value: [], notes: [] };
  const normBody = normalizeQuoteWhitespace(body);
  const kept: ReviewIssue[] = [];
  const notes: string[] = [];
  for (const item of issues) {
    if (item.quote && (body.includes(item.quote) || hasNormalizedQuote(normBody, item.quote))) {
      kept.push(item);
    } else if (item.omission === true && item.issue.trim() && item.fix.trim()) {
      kept.push(item.quote ? { ...item, quote: "" } : item);
      if (item.quote) notes.push(`遗漏类问题保留并清空无法定位引文：${item.quote}`);
    } else {
      notes.push(`已剔除不可定位引文：${item.quote || "(空)"}`);
    }
  }
  if (kept.length === 0 && notes.length > 0) {
    throw new AppError("model.output_invalid", "审读引文全部不可定位，触发内容重试");
  }
  return { value: kept, notes };
}
