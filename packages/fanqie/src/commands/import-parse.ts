/**
 * 两遍扫描序号连续性生肉 TXT 切分器（对齐 fanqie-workbench v5.6.0 io_ops.py）：
 * - Pass 1 投票主导章号风格与 Markdown 标题层级，收集卷标、卷内联章、番外/附录及 3 类手误候选；
 * - Pass 2 严格按序号连续性裁决、自动检测卷内重编号偏移（volumeResets）、无损保留序言/第0章/番外附录。
 */
import { countHan, countHanAndFanqie } from "../domain/rules.js";
import {
  CN_NUM_CHARS,
  TITLE_PROSE_LEAD,
  cleanInvisible,
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  extractFilenameOrder,
  extractMarkdownTitleAndBody,
  formatChapterId,
  normalizeDigits,
  parseChineseNumber,
  plainTitleOk,
  stripChapterNotes,
  type LegacyEncoding,
} from "./import-numerals.js";

export {
  cleanInvisible,
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  extractFilenameOrder,
  extractMarkdownTitleAndBody,
  formatChapterId,
  normalizeDigits,
  parseChineseNumber,
  type LegacyEncoding,
};

export type LegacyDuplicateStrategy = "refuse" | "suffix" | "sequential";
export type LegacyPrefaceMode = "file" | "merge-into-first" | "skip";

export interface LegacyChapterChunk {
  number: number | null;
  rawNumber?: number | null;
  title: string;
  body: string;
  volume?: string;
  line?: number;
  kind?: "prelude" | "chapter" | "extra" | "appendix";
  sourceFilename?: string;
}

export interface LegacyVolumeInfo {
  line: number;
  label: string;
  prefaceHan: number;
  body?: string;
}

export interface LegacyDuplicateDetail {
  chapter: number;
  occurrences: Array<{ line: number; title: string }>;
}

export interface LegacySplitOptions {
  stripNotes?: boolean;
  onDuplicate?: LegacyDuplicateStrategy;
  prefaceMode?: LegacyPrefaceMode;
}

export interface LegacySplitReport {
  chunks: LegacyChapterChunk[];
  extras: LegacyChapterChunk[];
  volumes: LegacyVolumeInfo[];
  volumeResets: Array<{ volume: string; offset: number }>;
  hasPrelude: boolean;
  preludeChars: number;
  emptyHeadings: string[];
  duplicates: number[];
  duplicateDetails: LegacyDuplicateDetail[];
  missing: number[];
  garbleCount: number;
}

const SPLIT_VOLUME_RE = new RegExp(
  `^\\s*(?:#{1,3}\\s*)?第\\s*([0-9]{1,4}|[${CN_NUM_CHARS}]+)\\s*[卷部](?:[\\s：:、.\\-]+(.*))?$`,
);
const SPLIT_CHAPTER_RE = new RegExp(
  `^\\s*(#{1,6}\\s*)?(?:第\\s*([0-9]{1,5}|[${CN_NUM_CHARS}]+)\\s*` +
    `(?:章(?!程|节|宗|案|法|礼|规)(?:\\s*[:：、.\\-]\\s*|\\s*)|[节回](?:\\s*[:：、.\\-]\\s*|\\s+|$))` +
    `|(?:Chapter|CHAPTER)\\s+([0-9]{1,5})(?:\\s*[:：、.\\-]\\s*|\\s+|$)` +
    `|C([0-9]{1,5})(?!\\d)(?:\\s*[:：、.\\-]\\s*|\\s+|$))(.*)$`,
  "i",
);
const SPLIT_EXTRA_RE =
  /^\s*(#{1,6}\s*)?(番外|外传|后记|完本感言|上架感言|单章感言|请假条?|卷末总结|作者的话|作者有话说)(?:[\s：:、.—0-9一二三四五六七八九十零〇-]+.*)?$/;
const SPLIT_TYPO_NO_ZHANG_RE = /^\s*(#{1,6}\s*)?第\s*([0-9]{1,5})\s+(\S.*)$/;
const SPLIT_TYPO_PIAN_RE = new RegExp(
  `^\\s*(#{1,6}\\s*)?第\\s*([0-9]{1,5}|[${CN_NUM_CHARS}]+)\\s*篇(?:\\s*[:：、.\\-]\\s*|\\s+)(.*)$`,
);
const SPLIT_TYPO_NO_DI_RE =
  /^\s*(#{1,6}\s*)?([0-9]{1,5})章(?!程|节|宗|案|法|礼|规)(?:\s*[:：、.-]\s*|\s+)(.*)$/;
const SPLIT_PLAIN_JIE_RE = new RegExp(`^第\\s*(?:[0-9]{1,5}|[${CN_NUM_CHARS}]+)\\s*节`);
const SPLIT_SHORT_BARE_C_RE = /^C[0-9]{1,2}(?!\d)/i;
const SPLIT_BRACKET_OPENERS = "《【（(「『[";
const TYPO_NO_ZHANG_PROSE_LEAD = [..."个次天年月日名位种件步条层重回遍项道把张句声阵股拳刀剑"];
const UNSEP_PROSE_BODY_RE = /[。！？，,；;他她它我你]/;

interface RawCandidate {
  kind: "volume" | "vol_inline" | "chapter" | "extra" | "appendix";
  lineIdx: number;
  stripped: string;
  label?: string;
  volLabel?: string;
  num?: number;
  title: string;
  separated: boolean;
  style?: "cn" | "c";
  mdLevel: number;
  isMd: boolean;
  isShortC?: boolean;
  typo?: "" | "pian" | "no_di" | "no_zhang";
}

function collectPass1Candidates(lines: readonly string[]): {
  rawCands: RawCandidate[];
  preferCn: boolean;
  dominantMdLevel: number | null;
  sepNums: Set<number>;
} {
  const rawCands: RawCandidate[] = [];
  let cnVotes = 0;
  let cVotes = 0;
  let plainVotes = 0;
  const mdLevelCounts = new Map<number, number>();

  for (let i = 0; i < lines.length; i += 1) {
    const stripped = lines[i].trim();
    if (!stripped) continue;
    const isMd = stripped.startsWith("#");
    if (!isMd && stripped.length > 60) continue;
    const norm = normalizeDigits(stripped);

    const vm = SPLIT_VOLUME_RE.exec(norm);
    if (vm) {
      const volTitle = (vm[2] ?? "").trim();
      const inlineCm = volTitle ? SPLIT_CHAPTER_RE.exec(volTitle) : null;
      if (inlineCm) {
        const inMdPrefix = (inlineCm[1] ?? "").trim();
        const leadingHashes = isMd ? stripped.length - stripped.replace(/^#+/, "").length : 0;
        const inMdLv = inMdPrefix.length > 0 ? inMdPrefix.length : leadingHashes;
        const inNum = parseChineseNumber(inlineCm[2] ?? inlineCm[3] ?? inlineCm[4] ?? "");
        const inTitle = (inlineCm[5] ?? "").trim();
        const inSep =
          inlineCm[0].length === volTitle.length ||
          !/[章节回]$/.test(volTitle.slice(0, Math.max(0, volTitle.length - inTitle.length)));
        if (inNum !== null && (isMd || !SPLIT_PLAIN_JIE_RE.test(volTitle))) {
          const style: "cn" | "c" = inlineCm[2] ? "cn" : "c";
          const volLabel = stripped
            .replace(/^#+/, "")
            .replace(volTitle, "")
            .trim()
            .replace(/[ ：:、.-]+$/, "");
          rawCands.push({
            kind: "vol_inline",
            lineIdx: i,
            stripped,
            volLabel,
            num: inNum,
            title: inTitle,
            separated: inSep,
            style,
            mdLevel: inMdLv,
            isMd,
          });
          if (style === "cn") cnVotes += 1;
          else cVotes += 1;
          continue;
        }
      }
      if (isMd || !volTitle || plainTitleOk(volTitle, true)) {
        const label = stripped.replace(/^#+/, "").trim();
        rawCands.push({
          kind: "volume",
          lineIdx: i,
          stripped,
          label,
          title: label,
          separated: true,
          mdLevel: 0,
          isMd,
        });
        continue;
      }
    }

    const em = SPLIT_EXTRA_RE.exec(norm);
    if (em && stripped.length <= 40) {
      const hasQuote = /[“”「」『』"]/.test(stripped);
      if (isMd || (!hasQuote && !/[，、,]$/.test(stripped))) {
        const kw = em[2] ?? "";
        rawCands.push({
          kind: kw === "番外" || kw === "外传" ? "extra" : "appendix",
          lineIdx: i,
          stripped,
          title: stripped.replace(/^#+/, "").trim(),
          separated: true,
          mdLevel: 0,
          isMd,
        });
        continue;
      }
    }

    const cm = SPLIT_CHAPTER_RE.exec(norm);
    if (cm) {
      const mdLv = (cm[1] ?? "").trim().length;
      const isJie = !isMd && SPLIT_PLAIN_JIE_RE.test(norm);
      const isShortC = !isMd && SPLIT_SHORT_BARE_C_RE.test(norm);
      const style: "cn" | "c" = cm[2] ? "cn" : "c";
      const num = parseChineseNumber(cm[2] ?? cm[3] ?? cm[4] ?? "");
      if (num === null || isJie) continue;
      const title = (cm[5] ?? "").trim();
      const beforeTitleLen = norm.length - (cm[5] ?? "").length;
      const charBefore = beforeTitleLen > 0 ? (norm[beforeTitleLen - 1] ?? "") : "";
      const separated =
        beforeTitleLen === 0 ||
        !"章节回".includes(charBefore) ||
        (title.length > 0 && SPLIT_BRACKET_OPENERS.includes(title[0] ?? ""));
      if (style === "cn" && (mdLv > 0 || (separated && plainTitleOk(title, true)))) cnVotes += 1;
      else if (style === "c" && (mdLv > 0 || !isShortC)) cVotes += 1;
      if (mdLv > 0) {
        if (separated || style === "c") mdLevelCounts.set(mdLv, (mdLevelCounts.get(mdLv) ?? 0) + 1);
      } else if (separated && (style === "cn" || !isShortC)) {
        plainVotes += 1;
      }
      rawCands.push({
        kind: "chapter",
        lineIdx: i,
        stripped,
        num,
        title,
        separated,
        style,
        mdLevel: mdLv,
        isMd,
        isShortC,
        typo: "",
      });
      continue;
    }

    let tm = SPLIT_TYPO_PIAN_RE.exec(norm);
    let typoKind: "pian" | "no_di" | "no_zhang" = "pian";
    if (!tm) {
      tm = SPLIT_TYPO_NO_DI_RE.exec(norm);
      typoKind = "no_di";
    }
    if (!tm) {
      tm = SPLIT_TYPO_NO_ZHANG_RE.exec(norm);
      typoKind = "no_zhang";
    }
    if (tm) {
      const tNum = parseChineseNumber(tm[2] ?? "");
      if (tNum !== null && tNum > 0) {
        rawCands.push({
          kind: "chapter",
          lineIdx: i,
          stripped,
          num: tNum,
          title: (tm[3] ?? "").trim(),
          separated: true,
          style: "cn",
          mdLevel: (tm[1] ?? "").trim().length,
          isMd,
          isShortC: false,
          typo: typoKind,
        });
      }
    }
  }

  const preferCn = cnVotes > 0 && (cVotes === 0 || cnVotes >= cVotes * 2);
  let dominantMdLevel: number | null = null;
  let totalMdVotes = 0;
  let topMdCount = 0;
  for (const [lv, cnt] of mdLevelCounts) {
    totalMdVotes += cnt;
    if (cnt > topMdCount) {
      topMdCount = cnt;
      dominantMdLevel = lv;
    }
  }
  if (totalMdVotes < plainVotes) dominantMdLevel = null;

  const sepNums = new Set<number>();
  for (const c of rawCands) {
    if (
      (c.kind === "chapter" || c.kind === "vol_inline") &&
      (c.separated || c.isMd) &&
      c.num !== undefined
    ) {
      sepNums.add(c.num);
    }
  }
  return { rawCands, preferCn, dominantMdLevel, sepNums };
}

export function splitLegacyChaptersDetailed(
  rawText: string,
  opts: LegacySplitOptions = {},
): LegacySplitReport {
  const normalized = cleanInvisible(rawText.replace(/\r\n?/g, "\n"));
  const lines = normalized.split("\n");
  const garbleCount = (normalized.match(/\ufffd/g) ?? []).length;
  const { rawCands, preferCn, dominantMdLevel, sepNums } = collectPass1Candidates(lines);

  interface SegRec {
    kind: "preface" | "volume" | "zero" | "entry" | "extra" | "appendix";
    startLine: number;
    headingLine: number;
    chapter?: number;
    rawChapter?: number;
    title: string;
    volume?: string;
    volIdx?: number;
  }

  const segments: SegRec[] = [{ kind: "preface", startLine: 0, headingLine: 0, title: "楔子" }];
  const segEnds: number[] = [];
  const volumes: LegacyVolumeInfo[] = [];
  const volumeResets: Array<{ volume: string; offset: number }> = [];

  let curVolume = "";
  let lastNum: number | null = null;
  let sawVolumeSinceCh = false;
  let volOffset = 0;

  for (const c of rawCands) {
    if (c.kind === "volume") {
      segEnds.push(c.lineIdx);
      curVolume = c.label ?? c.title;
      volumes.push({ line: c.lineIdx + 1, label: curVolume, prefaceHan: 0 });
      segments.push({
        kind: "volume",
        startLine: c.lineIdx + 1,
        headingLine: c.lineIdx + 1,
        title: curVolume,
        volIdx: volumes.length - 1,
      });
      sawVolumeSinceCh = true;
      continue;
    }
    if (c.kind === "extra" || c.kind === "appendix") {
      if (lastNum === null && !c.isMd) continue;
      segEnds.push(c.lineIdx);
      segments.push({
        kind: c.kind,
        startLine: c.lineIdx + 1,
        headingLine: c.lineIdx + 1,
        title: c.title,
        ...(curVolume ? { volume: curVolume } : {}),
      });
      continue;
    }
    if (c.kind === "chapter") {
      if (c.style === "c" && !c.isMd && (preferCn || c.isShortC)) continue;
      if (c.mdLevel > 0) {
        if (dominantMdLevel !== null && c.mdLevel !== dominantMdLevel) continue;
        if (dominantMdLevel === null && c.mdLevel >= 3) continue;
      }
    }

    const num = c.num ?? 0;
    let effNum = num;
    if (num > 0) {
      if (sawVolumeSinceCh && num === 1 && lastNum !== null && lastNum >= 2) {
        volOffset = lastNum;
        volumeResets.push({ volume: curVolume, offset: volOffset });
      }
      effNum = num + volOffset;
    }
    const isFirstCh = lastNum === null && (effNum === 0 || effNum === 1);
    const isSeq = lastNum !== null && effNum - lastNum >= 1 && effNum - lastNum <= 5;
    const isExactNext = lastNum !== null && effNum === lastNum + 1;

    let accepted = false;
    if (c.typo) {
      if (isExactNext && c.stripped.length <= 60) {
        accepted =
          c.typo !== "no_zhang" ||
          (c.title.length > 0 &&
            !TYPO_NO_ZHANG_PROSE_LEAD.some((p) => c.title.startsWith(p)) &&
            !/[。，,]$/.test(c.title));
      }
    } else if (num === 0) {
      accepted = c.isMd || (c.separated && c.stripped.length <= 60);
    } else if (!c.separated && !c.isMd) {
      accepted =
        c.stripped.length <= 35 &&
        (isFirstCh || isExactNext) &&
        (!c.title ||
          (!TITLE_PROSE_LEAD.some((p) => c.title.startsWith(p)) &&
            !UNSEP_PROSE_BODY_RE.test(c.title))) &&
        !sepNums.has(num);
    } else if (c.isMd) {
      accepted = true;
    } else if (isSeq || isFirstCh) {
      accepted = c.stripped.length <= 60;
    } else if (plainTitleOk(c.title, true)) {
      accepted = !(c.style === "c" && lastNum !== null && effNum - lastNum > 50);
    }
    if (!accepted) continue;

    segEnds.push(c.lineIdx);
    if (c.kind === "vol_inline" && c.volLabel) {
      curVolume = c.volLabel;
      volumes.push({ line: c.lineIdx + 1, label: curVolume, prefaceHan: 0 });
    }
    segments.push({
      kind: effNum === 0 ? "zero" : "entry",
      startLine: c.lineIdx + 1,
      headingLine: c.lineIdx + 1,
      chapter: effNum,
      rawChapter: num,
      title: c.stripped.replace(/^#+\s*/, "").trim(),
      ...(curVolume ? { volume: curVolume } : {}),
    });
    if (effNum > 0) {
      lastNum = effNum;
      sawVolumeSinceCh = false;
    }
  }
  segEnds.push(lines.length);

  let preludeBody = "";
  const zeroChunks: LegacyChapterChunk[] = [];
  const chapterEntries: LegacyChapterChunk[] = [];
  const extras: LegacyChapterChunk[] = [];
  const emptyHeadings: string[] = [];

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const endLine = segEnds[i] ?? lines.length;
    let body = endLine > seg.startLine ? lines.slice(seg.startLine, endLine).join("\n").trim() : "";
    if (seg.kind === "preface") {
      preludeBody = body;
    } else if (seg.kind === "volume" && seg.volIdx !== undefined) {
      const vol = volumes[seg.volIdx];
      if (vol) {
        vol.prefaceHan = countHan(body);
        if (body) vol.body = body;
      }
    } else if (seg.kind === "extra" || seg.kind === "appendix") {
      extras.push({
        number: null,
        title: seg.title,
        body,
        ...(seg.volume ? { volume: seg.volume } : {}),
        line: seg.headingLine,
        kind: seg.kind,
      });
    } else if (seg.kind === "zero") {
      if (body) {
        zeroChunks.push({
          number: 0,
          title: seg.title || "楔子",
          body,
          line: seg.headingLine,
          kind: "prelude",
        });
      }
    } else {
      if (opts.stripNotes) body = stripChapterNotes(body);
      if (body.length === 0 || countHanAndFanqie(body).han === 0) {
        emptyHeadings.push(seg.title);
        continue;
      }
      chapterEntries.push({
        number: seg.chapter ?? null,
        rawNumber: seg.rawChapter ?? null,
        title: seg.title,
        body,
        ...(seg.volume ? { volume: seg.volume } : {}),
        line: seg.headingLine,
        kind: "chapter",
      });
    }
  }

  if (chapterEntries.length === 0) {
    const whole = normalized.trim();
    return {
      chunks: whole ? [{ number: 1, title: "第1章", body: whole, kind: "chapter" }] : [],
      extras,
      volumes,
      volumeResets,
      hasPrelude: false,
      preludeChars: 0,
      emptyHeadings,
      duplicates: [],
      duplicateDetails: [],
      missing: [],
      garbleCount,
    };
  }

  const seenCounts = new Map<number, Array<{ line: number; title: string }>>();
  for (const ch of chapterEntries) {
    if (ch.number === null) continue;
    const list = seenCounts.get(ch.number) ?? [];
    list.push({ line: ch.line ?? 0, title: ch.title });
    seenCounts.set(ch.number, list);
  }
  const duplicates = [...seenCounts.entries()]
    .filter(([, occ]) => occ.length > 1)
    .map(([num]) => num)
    .sort((a, b) => a - b);
  const duplicateDetails: LegacyDuplicateDetail[] = duplicates.map((num) => ({
    chapter: num,
    occurrences: seenCounts.get(num) ?? [],
  }));
  const uniqueNums = [...seenCounts.keys()].sort((a, b) => a - b);
  const missing: number[] = [];
  if (uniqueNums.length > 0) {
    for (let n = uniqueNums[0]; n <= uniqueNums[uniqueNums.length - 1]; n += 1) {
      if (!seenCounts.has(n)) missing.push(n);
    }
  }

  const prefaceMode = opts.prefaceMode ?? "file";
  const combinedPrelude = [...(preludeBody ? [preludeBody] : []), ...zeroChunks.map((z) => z.body)]
    .join("\n\n")
    .trim();
  const hasPrelude = combinedPrelude.length > 0;
  let finalChunks: LegacyChapterChunk[] = [...chapterEntries];
  if (hasPrelude) {
    if (prefaceMode === "merge-into-first" && finalChunks.length > 0) {
      finalChunks[0] = { ...finalChunks[0], body: `${combinedPrelude}\n\n${finalChunks[0].body}` };
    } else if (prefaceMode === "file") {
      finalChunks = [
        {
          number: 0,
          title: zeroChunks[0]?.title || "楔子",
          body: combinedPrelude,
          kind: "prelude",
        },
        ...finalChunks,
      ];
    }
  }

  return {
    chunks: finalChunks,
    extras,
    volumes,
    volumeResets,
    hasPrelude,
    preludeChars: combinedPrelude.length,
    emptyHeadings,
    duplicates,
    duplicateDetails,
    missing,
    garbleCount,
  };
}

export function splitLegacyChapters(rawText: string): LegacyChapterChunk[] {
  return splitLegacyChaptersDetailed(rawText).chunks;
}
