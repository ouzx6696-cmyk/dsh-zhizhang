/**
 * 生肉 TXT 导入数字解析、编码清理、标题校验与作者话剥离原语（对齐 fanqie-workbench v5.6.0 common.py）。
 */
import { decodeTextBytes, type TextEncoding } from "@zhizhang/core/text";
import { SEPARATOR_LINE_RE } from "../domain/rules.js";

export type LegacyEncoding = TextEncoding;

export const CN_NUM_CHARS = "零〇一二两三四五六七八九十百千万廿卅壹贰叁肆伍陆柒捌玖拾佰仟萬";

const INVISIBLE_CHARS_RE = /(?:\ufeff|\u200b|\u200c|\u200d|\u2060)/g;
const TITLE_SENTENCE_PUNCT = /[。；…;]/;
const TITLE_UNSEP_PUNCT = /[！？!?，、,]/;
export const TITLE_PROSE_LEAD = [..."的了着过是也都就又还里中前后时完写看说到讲"];

const AUTHOR_NOTE_HEAD_RE =
  /^(?:PS|P\.S\.|ps|作者有话说|作者的话|求(?:月票|推荐票|催更|助力|打赏|好评|书架)|(?:第[一二三四五六七八九十0-9]+更|加更|爆更|今日(?:第|已)|感谢.*?(?:打赏|礼物|助力)))/i;

const CN_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  壹: 1,
  贰: 2,
  叁: 3,
  肆: 4,
  伍: 5,
  陆: 6,
  柒: 7,
  捌: 8,
  玖: 9,
};

const CN_UNITS: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
  拾: 10,
  佰: 100,
  仟: 1000,
  萬: 10000,
};

const CN_SPECIAL_TENS: Readonly<Record<string, number>> = { 廿: 20, 卅: 30 };

export function normalizeDigits(text: string): string {
  return text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function cleanInvisible(text: string): string {
  return INVISIBLE_CHARS_RE.test(text) ? text.replace(INVISIBLE_CHARS_RE, "") : text;
}

export function decodeTextBufferWithEncoding(buf: Uint8Array): {
  text: string;
  encoding: LegacyEncoding;
} {
  const decoded = decodeTextBytes(buf);
  return { text: cleanInvisible(decoded.text), encoding: decoded.encoding };
}

export function decodeTextBuffer(buf: Uint8Array): string {
  return decodeTextBufferWithEncoding(buf).text;
}

export function parseChineseNumber(raw: string): number | null {
  const token = normalizeDigits(raw.trim());
  if (!token) return null;
  if (/^\d+$/.test(token)) return Number.parseInt(token, 10);
  if (Array.from(token).every((ch) => ch in CN_DIGITS)) {
    let val = 0;
    for (const ch of token) val = val * 10 + CN_DIGITS[ch];
    return val;
  }

  let total = 0;
  let section = 0;
  let num = 0;
  let hasNum = false;
  let seenZero = false;
  let hadZeroBeforeNum = false;
  let seenWan = false;
  let lastUnit = 1_000_000_000;

  for (const ch of token) {
    if (ch in CN_DIGITS) {
      const d = CN_DIGITS[ch];
      if (d === 0) {
        if (seenZero || hasNum || (total === 0 && section === 0)) return null;
        seenZero = true;
      } else {
        if (hasNum) return null;
        num = d;
        hasNum = true;
        hadZeroBeforeNum = seenZero;
        seenZero = false;
      }
    } else if (ch in CN_SPECIAL_TENS) {
      if (10 >= lastUnit || hasNum) return null;
      section += CN_SPECIAL_TENS[ch];
      seenZero = false;
      hadZeroBeforeNum = false;
      lastUnit = 10;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      if (unit === 10000) {
        if (seenWan || seenZero || (section === 0 && !hasNum)) return null;
        total += (section + num) * unit;
        section = 0;
        num = 0;
        hasNum = false;
        hadZeroBeforeNum = false;
        seenWan = true;
        lastUnit = 10000;
      } else {
        if (unit >= lastUnit) return null;
        if (!hasNum) {
          if (unit === 10 && (!seenZero || total > 0 || section > 0)) {
            num = 1;
            seenZero = false;
          } else {
            return null;
          }
        }
        section += num * unit;
        num = 0;
        hasNum = false;
        hadZeroBeforeNum = false;
        lastUnit = unit;
      }
    } else {
      return null;
    }
  }
  if (seenZero) return null;
  if (
    hasNum &&
    !hadZeroBeforeNum &&
    (lastUnit === 100 || lastUnit === 1000 || lastUnit === 10000)
  ) {
    num *= Math.floor(lastUnit / 10);
  }
  return total + section + num;
}

export function plainTitleOk(title: string, separated: boolean): boolean {
  const t = title.trim();
  if (t.length > 30 || TITLE_SENTENCE_PUNCT.test(t) || /[，、,]$/.test(t)) return false;
  if (!separated && (TITLE_UNSEP_PUNCT.test(t) || TITLE_PROSE_LEAD.some((p) => t.startsWith(p)))) {
    return false;
  }
  return true;
}

export function stripChapterNotes(body: string): string {
  const lines = body.split("\n");
  while (lines.length > 0) {
    const tail = lines[lines.length - 1]?.trim() ?? "";
    if (!tail) {
      lines.pop();
      continue;
    }
    SEPARATOR_LINE_RE.lastIndex = 0;
    if (SEPARATOR_LINE_RE.test(tail)) {
      lines.pop();
      continue;
    }
    if (AUTHOR_NOTE_HEAD_RE.test(tail) && tail.length <= 120) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines
    .filter((ln) => {
      SEPARATOR_LINE_RE.lastIndex = 0;
      return !SEPARATOR_LINE_RE.test(ln.trim());
    })
    .join("\n")
    .trim();
}

export function formatChapterId(index: number): string {
  return `C${String(index).padStart(3, "0")}`;
}

export function extractFilenameOrder(filename: string): number {
  const stem = normalizeDigits(filename.replace(/\.[^.]+$/, ""));
  const cnMatch = new RegExp(`第([${CN_NUM_CHARS}\\d]+)[章节回]`).exec(stem);
  if (cnMatch) {
    const parsed = parseChineseNumber(cnMatch[1]);
    if (parsed !== null) return parsed;
  }
  const numMatch = /(\d+)/.exec(stem);
  return numMatch ? Number.parseInt(numMatch[1], 10) : Number.MAX_SAFE_INTEGER;
}

export function extractMarkdownTitleAndBody(
  raw: string,
  fallbackTitle: string,
): { title: string; body: string } {
  const normalized = cleanInvisible(raw.replace(/\r\n?/g, "\n")).trim();
  const firstBreak = normalized.indexOf("\n");
  const firstLine = (firstBreak === -1 ? normalized : normalized.slice(0, firstBreak)).trim();
  if (firstLine.startsWith("# ")) {
    const title = firstLine.slice(2).trim() || fallbackTitle;
    const body = firstBreak === -1 ? "" : normalized.slice(firstBreak + 1).trim();
    return { title, body };
  }
  return { title: fallbackTitle, body: normalized };
}
