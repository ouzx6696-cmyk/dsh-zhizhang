/**
 * L0 创作基因与样段自检、正文有效末段提取与召唤清单悬空/坍缩名检查。
 * 严格遵循：已采用正文高于未写大纲；降级摘录仅取正文末段，绝不以旧纲覆盖既成事实。
 */
import type { Entity } from "../bible/types.js";
import {
  AI_NAMES_RE,
  FIRST_ORDER_RE,
  L0_SAMPLE_AVG_PARA_MAX,
  L0_SAMPLE_STRUCT_MIN,
  SECOND_ORDER_RE,
  STRUCT_COLLOQ_RE,
  SYMMETRIC_CLICHE_RE,
  countHan,
  isIgnoredAiName,
  isLuchenIdiomHit,
  isSeparatorOrSceneBreak,
} from "../domain/rules.js";
import type { OverdueForeshadowing } from "../domain/voice-baseline.js";

const AUTHOR_NOTE_TAIL_RE =
  /^(?:PS|P\.S\.|ps|作者有话说|作者的话|求(?:月票|推荐票|催更|助力|打赏|好评|书架)|(?:第[一二三四五六七八九十0-9]+更|加更|爆更|今日(?:第|已)|感谢.*?(?:打赏|礼物|助力)))/i;

export interface ContextCompileWarnings {
  continuity?: string[];
  missingOutline: string[];
  missingCharacters: string[];
  missingForeshadowing: string[];
  overdueForeshadowing: OverdueForeshadowing[];
  sampleHygiene: string[];
  aiCollapsedNames: string[];
  coldStart: boolean;
  takeoverPublishedHint: boolean;
}

/** 校验 L0 原生品味样段：防止一阶/对称/二阶套话或板结厚段在全书放大；旧书（>=20已发章）豁免二阶词告警。 */
export function lintL0NativeSamples(
  samples: readonly string[],
  opts: { isTakeover?: boolean } = {},
): string[] {
  const cleaned = samples.map((s) => s.trim()).filter(Boolean);
  if (cleaned.length === 0) return [];
  const body = cleaned.join("\n");
  const notes: string[] = [];

  const fo = [...new Set(body.match(FIRST_ORDER_RE) ?? [])].sort();
  const so = [...new Set(body.match(SECOND_ORDER_RE) ?? [])].sort();
  const sym = body.match(SYMMETRIC_CLICHE_RE) ?? [];
  if (fo.length > 0) {
    notes.push(`L0样段含一阶套话（${fo.join("、")}），易全书放大`);
  }
  if (sym.length > 0) {
    notes.push(`L0样段含对称解释句（${sym[0]}），易全书放大`);
  }
  if (so.length > 0 && !opts.isTakeover) {
    notes.push(`L0样段含二阶套词（${so.join("、")}），易被后续章节高频复读`);
  }

  const paraHans = body
    .split("\n")
    .map((ln) => countHan(ln.trim()))
    .filter((h) => h >= 8);
  const sampleHan = paraHans.reduce((s, h) => s + h, 0);
  if (sampleHan >= 120 && paraHans.length > 0) {
    const avgP = Math.round((sampleHan / paraHans.length) * 10) / 10;
    const struct1k =
      Math.round((((body.match(STRUCT_COLLOQ_RE) ?? []).length * 1000) / sampleHan) * 10) / 10;
    if (avgP > L0_SAMPLE_AVG_PARA_MAX) {
      notes.push(`L0样段段均偏厚（${avgP} 字），易带偏整书段长`);
    }
    if (struct1k < L0_SAMPLE_STRUCT_MIN) {
      notes.push(`L0样段口语结构偏干（的/了/着 ${struct1k}/千字），易诱发全书脱水`);
    }
  }
  return notes;
}

/** 扫描人物库与出场清单中的 AI 坍缩名（支持 ignoreNames 与陆沉典故豁免）。 */
export function detectAiCollapsedCastNames(
  entities: readonly Entity[],
  involvedEntities: readonly string[],
  ignoreNames: readonly string[] = [],
): string[] {
  const ignored = new Set(ignoreNames.map((n) => n.trim()).filter(Boolean));
  const candidates: string[] = [...involvedEntities];
  for (const e of entities) {
    if (e.kind === "character") {
      candidates.push(e.name);
      candidates.push(...e.aliases);
    }
  }
  const hits: string[] = [];
  for (const cand of candidates) {
    AI_NAMES_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = AI_NAMES_RE.exec(cand)) !== null) {
      const hit = m[0];
      if (!isIgnoredAiName(hit, ignored) && !isLuchenIdiomHit(cand, m.index, hit)) {
        if (!hits.includes(hit)) hits.push(hit);
      }
    }
  }
  return hits;
}

/**
 * 提取章节末 1–2 行有效正文（跳过分隔线与末尾 PS/求月票等作者话块），
 * 用于 L2 超预算渐进降级时保留真实钩子与末段事实。
 */
export function extractMeaningfulTail(bodyText: string, maxChars = 80): string {
  const nonEmpty = bodyText
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((ln) => ln.trim())
    .filter(Boolean);

  let effective = nonEmpty;
  const tailScanStart = Math.max(0, nonEmpty.length - 12);
  for (let i = nonEmpty.length - 1; i >= tailScanStart; i -= 1) {
    if (AUTHOR_NOTE_TAIL_RE.test(nonEmpty[i])) {
      effective = nonEmpty.slice(0, i);
      break;
    }
  }

  const contentLines = effective.filter(
    (s) => !isSeparatorOrSceneBreak(s) && !(AUTHOR_NOTE_TAIL_RE.test(s) && s.length <= 120),
  );
  if (contentLines.length === 0) return "（无有效末段）";

  const goodLines = contentLines.filter((s) => countHan(s) >= 4);
  if (goodLines.length === 0) {
    const tail = contentLines[contentLines.length - 1] ?? "";
    return tail.slice(-maxChars);
  }
  const last = goodLines[goodLines.length - 1] ?? "";
  if (last.length >= maxChars) return last.slice(-maxChars);
  if (goodLines.length >= 2 && last.length < 24) {
    const budget = maxChars - last.length - 3;
    if (budget >= 8) {
      const prev = goodLines[goodLines.length - 2] ?? "";
      const prevPart = prev.length > budget ? prev.slice(-budget) : prev;
      return `${prevPart} / ${last}`;
    }
  }
  return last;
}
