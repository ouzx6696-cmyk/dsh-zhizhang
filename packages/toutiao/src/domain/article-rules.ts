import { AppError } from "@zhizhang/core/errors";
import { countTitleLength } from "../rules/text-length.js";
import { normalizeQuoteWhitespace } from "@zhizhang/core/text";
import { HUMAN_MARKERS, PARTICLE_RE } from "../rules/constants.js";
import { extractClaimCandidates, type ClaimCandidate } from "./claims.js";

export interface AntiGamingCounts {
  oralMarkers: number;
  headings: number;
}

export interface AntiGamingReport {
  before: AntiGamingCounts;
  after: AntiGamingCounts;
  oralDelta: number;
  headingDelta: number;
  warnings: string[];
}

export function resolveDraftTrack(input: {
  genre?: string;
  driver?: string;
  line?: string;
}): "news" | "story" | "micro" {
  if (input.genre === "微头条") return "micro";
  if (input.driver === "故事型" || input.line === "故事线") return "story";
  return "news";
}

export function validateTitleMatrix(
  candidates: Array<{ text: string; motif: string }>,
  titleMax: number,
): { valid: Array<{ text: string; motif: string }>; dropped: string[] } {
  const valid: Array<{ text: string; motif: string }> = [];
  const dropped: string[] = [];
  for (const item of candidates) {
    if (countTitleLength(item.text) <= titleMax) valid.push(item);
    else dropped.push(`${item.text}（超出 ${titleMax} 字）`);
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

export function countOralMarkersAndHeadings(text: string): AntiGamingCounts {
  let oralMarkers = 0;
  for (const marker of HUMAN_MARKERS) {
    let idx = 0;
    while ((idx = text.indexOf(marker, idx)) !== -1) {
      oralMarkers += 1;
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

// Numeric fragments inside another number are not locations. A valid location is
// still not a fact check: the author must compare subject, unit and time.
function locateEvidence(text: string, anchor: string, kind: ClaimCandidate["kind"]) {
  if (anchor.length < 2) return;
  const numeric = kind === "number" || kind === "date";
  for (let at = text.indexOf(anchor); at >= 0; at = text.indexOf(anchor, at + 1)) {
    const end = at + anchor.length;
    if (numeric) {
      const left = text.slice(Math.max(0, at - 2), at);
      const right = text.slice(end, end + 2);
      if (/\d[.,，]?$/.test(left) || (/\d$/.test(anchor) && /^[.,，]?\d/.test(right))) continue;
    }
    const start = Math.max(0, at - 90);
    return text.slice(start, Math.max(start + 300, end));
  }
}

/** 零模型成本原文逐字证据初检：对照全部已登记来源核对草稿中的数值/时间/机构/引号声明。 */
export function verifyClaimsAgainstSources(
  draftText: string,
  sources: ReadonlyArray<{ id: string; text: string; hash: string }>,
): { claims: ClaimCandidate[]; locatedCount: number; unlocatedCount: number } {
  const candidates = extractClaimCandidates(draftText);
  const normSources = sources.map((s) => ({ ...s, norm: normalizeQuoteWhitespace(s.text) }));
  let locatedCount = 0;
  let unlocatedCount = 0;
  const claims = candidates.map((cand): ClaimCandidate => {
    const anchor = normalizeQuoteWhitespace(cand.text.replace(/[“”"]/g, ""));
    for (const source of normSources) {
      const evidence = locateEvidence(source.norm, anchor, cand.kind);
      if (!evidence) continue;
      locatedCount += 1;
      return {
        ...cand,
        status: "located",
        reviewRequired: true,
        evidence,
        sourceId: source.id,
        sourceHash: source.hash,
      };
    }
    unlocatedCount += 1;
    return { ...cand, status: "unlocated" };
  });
  return { claims, locatedCount, unlocatedCount };
}
