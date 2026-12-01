import { AppError } from "@zhizhang/core/errors";
import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextBlock, ContextPacket } from "@zhizhang/core/pipeline";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import { extractClaimCandidates, type ClaimCandidate } from "../../domain/claims.js";
import { HUMAN_MARKERS, PARTICLE_RE } from "../../rules/constants.js";
import type {
  AntiGamingCounts,
  AntiGamingReport,
  ArticleReq,
  BlueprintOutput,
  FactCheckOutput,
} from "./schemas.js";

export function resolveDraftTrack(
  req: Pick<ArticleReq, "genre" | "driver" | "line">,
): "news" | "story" | "micro" {
  if (req.genre === "微头条") return "micro";
  if (req.driver === "故事型" || req.line === "故事线") return "story";
  return "news";
}

export interface ArticleRouteDirective {
  index: number;
  label: string;
  directive: string;
}

const ARTICLE_ROUTES: ReadonlyArray<ArticleRouteDirective> = [
  {
    index: 0,
    label: "处境切口",
    directive:
      "切角 A（处境切口）：从锚点人物此刻最具体的现场动作与窘境切入，重细节代入、对话质感与普通人共鸣。",
  },
  {
    index: 1,
    label: "反常识痛点",
    directive:
      "切角 B（反常识痛点）：开篇直球戳破大众常见误解或隐藏代价，重信息增量、利益对比与观点锐度。",
  },
  {
    index: 2,
    label: "双面视角",
    directive:
      "切角 C（双面视角）：并置同一事件下两方当事人的底线与难处，让事实与原话自己碰撞出讨论空间。",
  },
];

export function articleRouteForBranch(
  branchIndex: number | undefined,
  totalBranches: number,
): ArticleRouteDirective | undefined {
  if (totalBranches <= 1) return undefined;
  return ARTICLE_ROUTES[(branchIndex ?? 0) % ARTICLE_ROUTES.length];
}

export function validateTitleMatrix(
  candidates: Array<{ text: string; motif: string }>,
  titleMax: number,
): { valid: Array<{ text: string; motif: string }>; dropped: string[] } {
  const valid: Array<{ text: string; motif: string }> = [];
  const dropped: string[] = [];
  for (const item of candidates) {
    if (item.text.length <= titleMax) {
      valid.push(item);
    } else {
      dropped.push(`${item.text}（超出 ${titleMax} 字）`);
    }
  }
  const motifs = new Set(valid.map((v) => v.motif));
  if (valid.length < 5 || motifs.size < 3) {
    throw new AppError("model.output_invalid", "标题矩阵需 ≥5 个合规标题且覆盖 ≥3 个母体", {
      validCount: valid.length,
      motifCount: motifs.size,
    });
  }
  return { valid, dropped };
}

export interface RegisteredSourceRef {
  id: string;
  text: string;
  hash: string;
}

export function filterChangedParagraphClaims(
  nextDraft: string,
  prevClaims: ClaimCandidate[],
  currentSourceHashes?: ReadonlyMap<string, string>,
): { reused: ClaimCandidate[]; toVerify: ClaimCandidate[] } {
  const fresh = extractClaimCandidates(nextDraft);
  const prevByPara = new Map<string, ClaimCandidate[]>();
  for (const c of prevClaims) {
    const list = prevByPara.get(c.paragraphHash) ?? [];
    list.push(c);
    prevByPara.set(c.paragraphHash, list);
  }
  const reused: ClaimCandidate[] = [];
  const toVerify: ClaimCandidate[] = [];
  for (const c of fresh) {
    const matched = prevByPara.get(c.paragraphHash)?.find((p) => {
      if (p.text !== c.text || p.status !== "supported") return false;
      if (!currentSourceHashes) return true;
      return Boolean(
        p.sourceId && p.sourceHash && currentSourceHashes.get(p.sourceId) === p.sourceHash,
      );
    });
    if (matched) reused.push({ ...matched, id: c.id });
    else toVerify.push(c);
  }
  return { reused, toVerify };
}

export function countOralMarkersAndHeadings(text: string): AntiGamingCounts {
  let oralMarkers = 0;
  for (const marker of HUMAN_MARKERS) {
    let idx = 0;
    while ((idx = text.indexOf(marker, idx)) !== -1) {
      oralMarkers++;
      idx += marker.length;
    }
  }
  const particles = text.match(PARTICLE_RE);
  if (particles) oralMarkers += particles.length;

  const headings = text.split(/\r?\n/).filter((line) => /^##\s+/.test(line.trim())).length;

  return { oralMarkers, headings };
}

export function evaluateAntiGaming(beforeText: string, afterText: string): AntiGamingReport {
  const before = countOralMarkersAndHeadings(beforeText);
  const after = countOralMarkersAndHeadings(afterText);
  const oralDelta = after.oralMarkers - before.oralMarkers;
  const headingDelta = after.headings - before.headings;
  const warnings: string[] = [];
  if (oralDelta > 0) {
    warnings.push(`口语标记在质检改稿后增加 ${oralDelta} 处，请核对是否靠堆口语词凑分`);
  }
  if (headingDelta > 0) {
    warnings.push(`小标题数量在质检改稿后增加 ${headingDelta} 处，请核对是否靠拆小标题凑结构分`);
  }
  return { before, after, oralDelta, headingDelta, warnings };
}

function pickLruStyle(recent: readonly string[], available: readonly string[]): string {
  if (available.length === 0) return "";
  const recentSet = new Set(recent.filter(Boolean));
  const unseen = available.find((s) => !recentSet.has(s));
  if (unseen) return unseen;
  const availableSet = new Set(available);
  for (const s of recent) {
    if (availableSet.has(s)) return s;
  }
  return available[0];
}

export function pickRotatedStyles(
  recentOpenings: string[] = [],
  recentEndings: string[] = [],
  availableOpenings: readonly string[] = [],
  availableEndings: readonly string[] = [],
): { openingStyle: string; endingStyle: string } {
  return {
    openingStyle: pickLruStyle(recentOpenings, availableOpenings),
    endingStyle: pickLruStyle(recentEndings, availableEndings),
  };
}

export function mergeFactResults(
  candidates: ClaimCandidate[],
  factOut: FactCheckOutput,
  sources?: readonly RegisteredSourceRef[],
): { merged: ClaimCandidate[]; notes: string[] } {
  const byId = new Map(factOut.claims.map((c) => [c.id, c]));
  const sourceById = sources
    ? new Map(sources.map((s) => [s.id, { ...s, norm: normalizeQuoteWhitespace(s.text) }]))
    : undefined;
  let unlocatedCount = 0;
  let unsupportedCount = 0;
  let downgradedCount = 0;
  const merged = candidates.map((cand) => {
    const hit = byId.get(cand.id);
    if (!hit) {
      unlocatedCount++;
      return { ...cand, status: "unlocated" as const };
    }
    if (hit.status === "supported" && sourceById) {
      const src = hit.sourceId ? sourceById.get(hit.sourceId) : undefined;
      const normEv = hit.evidence ? normalizeQuoteWhitespace(hit.evidence) : "";
      const claimAnchor = cand.text.replace(/[“”]/g, "");
      const hasEnoughDetail =
        normEv.length >= 6 ||
        (normEv.length >= 2 && claimAnchor.length >= 2 && normEv.includes(claimAnchor));
      const locatedInSource = Boolean(
        src && hasEnoughDetail && hasNormalizedQuote(src.norm, normEv),
      );
      if (!locatedInSource) {
        unlocatedCount++;
        downgradedCount++;
        return {
          ...cand,
          status: "unlocated" as const,
          sourceId: hit.sourceId,
          evidence: hit.evidence,
        };
      }
      return {
        ...cand,
        status: "supported" as const,
        sourceId: hit.sourceId,
        sourceHash: src?.hash,
        evidence: hit.evidence,
      };
    }
    if (hit.status === "unlocated") unlocatedCount++;
    if (hit.status === "unsupported") unsupportedCount++;
    return {
      ...cand,
      status: hit.status,
      sourceId: hit.sourceId,
      evidence: hit.evidence,
    };
  });
  const notes: string[] = [];
  if (downgradedCount > 0) {
    notes.push(`有 ${downgradedCount} 条模型标注 supported 但原文未定位到引文，已降级为 unlocated`);
  }
  if (unlocatedCount > 0) {
    notes.push(`存在 ${unlocatedCount} 条 unlocated 事实待人工核对（不阻断流水线）`);
  }
  if (unsupportedCount > 0) {
    notes.push(`存在 ${unsupportedCount} 条 unsupported 事实需在改稿阶段核实或删改`);
  }
  return { merged, notes };
}

/**
 * 多路起稿轻量择优：结合标题规范、蓝图章节覆盖度、段落密度与口语堆砌惩罚选出最佳初稿，
 * 避免 draft×N 扇出后直接丢弃其余候选稿。
 */
export function selectBestDraftCandidate(
  candidates: readonly string[],
  title: string,
  blueprint: BlueprintOutput,
  options?: { isMicro?: boolean },
): { draft: string; index: number; score: number } {
  if (candidates.length === 0) {
    throw new AppError("model.output_invalid", "未生成可用起稿候选");
  }
  if (candidates.length === 1) {
    return { draft: candidates[0], index: 0, score: 0 };
  }

  const isMicro = Boolean(options?.isMicro);
  let bestIndex = 0;
  let bestScore = -Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const text = candidates[i];
    let score = 0;
    const paragraphs = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !p.startsWith("#"));
    const chars = text.replace(/\s+/g, "").length;
    const counts = countOralMarkersAndHeadings(text);

    if (isMicro) {
      if (!text.trimStart().startsWith("#")) score += 20;
      if (paragraphs.length >= 3) score += 15;
      if (chars >= 300 && chars <= 1200) score += 15;
    } else {
      if (text.startsWith(`# ${title}`) || text.startsWith("# ")) score += 20;
      const sectionCount = blueprint.sections.length;
      if (sectionCount > 0) {
        let covered = 0;
        for (const sec of blueprint.sections) {
          if (sec.heading && text.includes(sec.heading)) covered++;
        }
        score += Math.round((covered / sectionCount) * 35);
      }
      if (paragraphs.length >= 4) score += 15;
      if (chars >= 600) score += 15;
      if (sectionCount > 0 && counts.headings > sectionCount + 3) {
        score -= (counts.headings - sectionCount - 3) * 3;
      }
    }

    // 过度堆砌口语标记扣分
    if (counts.oralMarkers > 15) score -= Math.min(20, (counts.oralMarkers - 15) * 2);

    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return { draft: candidates[bestIndex], index: bestIndex, score: bestScore };
}

export function makeArticlePacket(
  parts: Array<{ id: string; text: string; reason: string; kind: ContextBlock["source"]["kind"] }>,
  budget: number,
): ContextPacket {
  const prefix: ContextBlock[] = [];
  const omitted: { id: string; why: string }[] = [];
  let remaining = budget;
  for (const part of parts) {
    const trimmed = part.text.trim();
    if (!trimmed) continue;
    let text = trimmed;
    let tokens = estimateTokensRaw(text);
    if (tokens > remaining && remaining > 200) {
      const keepChars = Math.max(200, Math.floor(remaining * 1.4));
      text = `${trimmed.slice(0, keepChars)}\n…（按预算截断）`;
      tokens = estimateTokensRaw(text);
    }
    if (tokens <= remaining || prefix.length === 0) {
      prefix.push({
        id: part.id,
        layer: 0,
        text,
        required: prefix.length === 0,
        tokens,
        reason: part.reason,
        source: { kind: part.kind, ref: part.id },
      });
      remaining = Math.max(0, remaining - tokens);
    } else {
      omitted.push({ id: part.id, why: "超出文章上下文预算" });
    }
  }
  const estimate = prefix.reduce((sum, b) => sum + b.tokens, 0);
  return { prefix, suffix: [], omitted, estimate };
}
