/** 浏览器安全的文本校验、正则转义与中文编码自动解码工具（零 node:* 依赖）。 */
import { AppError } from "../errors/app-error.js";

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const UNSAFE_SEGMENT_RE = /[\\/:*?"<>|]/;
const INVISIBLE_CHARS_RE = /(?:\ufeff|\u200b|\u200c|\u200d|\u2060)/g;
const FULLWIDTH_DIGIT_RE = /[０-９]/g;
const HAN_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;

/** 高频常用简体汉字采样表（用于识别 Big5 误按 GB18030 解码产生的罕见字乱码）。 */
const COMMON_SIMPLIFIED_HAN = new Set(
  "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严",
);

export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isWindowsReservedName(seg: string): boolean {
  const trimmed = seg.replace(/[\s.]+$/g, "");
  return !trimmed || WIN_RESERVED_RE.test(trimmed);
}

export function isValidResourceSegment(seg: string): boolean {
  return (
    Boolean(seg) &&
    seg !== "." &&
    seg !== ".." &&
    !UNSAFE_SEGMENT_RE.test(seg) &&
    !/[.\s]$/.test(seg) &&
    !hasControlChars(seg) &&
    !isWindowsReservedName(seg)
  );
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 清理文中残留 BOM（\ufeff）与零宽不可见字符（\u200b-\u200d、\u2060）。 */
export function cleanInvisibleChars(text: string): string {
  if (
    !text.includes("\ufeff") &&
    !text.includes("\u200b") &&
    !text.includes("\u200c") &&
    !text.includes("\u200d") &&
    !text.includes("\u2060")
  ) {
    return text;
  }
  return text.replace(INVISIBLE_CHARS_RE, "");
}

/** 将全角数字 ０-９ 转为 ASCII 0-9（不影响 ² 等上标）。 */
export function normalizeFullwidthDigits(text: string): string {
  return text.replace(FULLWIDTH_DIGIT_RE, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function commonHanRatio(text: string): { total: number; ratio: number } {
  const sample = text.slice(0, 50_000);
  const matches = sample.match(HAN_CHAR_RE);
  if (!matches || matches.length === 0) return { total: 0, ratio: 1 };
  let common = 0;
  for (const ch of matches) {
    if (COMMON_SIMPLIFIED_HAN.has(ch)) common += 1;
  }
  return { total: matches.length, ratio: common / matches.length };
}

function trySparseUtf8Recovery(raw: Uint8Array): string | undefined {
  const recovered = new TextDecoder("utf-8", { fatal: false }).decode(raw);
  let bad = 0;
  for (let i = 0; i < recovered.length; i += 1) {
    if (recovered.charCodeAt(i) === 0xfffd) bad += 1;
  }
  const limit = Math.max(4, Math.floor(raw.length * 0.0002));
  if (bad > 0 && bad <= limit) {
    const { total } = commonHanRatio(recovered);
    if (total > 0 || raw.length < 200) {
      return cleanInvisibleChars(recovered);
    }
  }
  return undefined;
}

export type TextEncoding =
  "utf-8" | "utf-8-bom" | "utf-8-recovered" | "utf-16le" | "utf-16be" | "gb18030" | "big5";

export interface DecodeTextOptions {
  /** 可选最大字节数上限（超出抛 input.invalid）。 */
  maxBytes?: number;
  /** 疑似 Big5 误按 GB18030 解码时的策略：reject（默认报错提示转 UTF-8）/ decode（按 Big5 解码）/ ignore。 */
  big5Mode?: "reject" | "decode" | "ignore";
}

/**
 * 自动识别 UTF-16LE/BE BOM、UTF-8、GB18030（含 Big5 误解保护与稀疏坏字节 UTF-8 恢复）解码文本字节流，
 * 并清理中段 BOM 与零宽不可见字符。
 */
export function decodeTextBytes(
  raw: Uint8Array,
  opts?: DecodeTextOptions,
): { text: string; encoding: TextEncoding } {
  if (opts?.maxBytes !== undefined && raw.byteLength > opts.maxBytes) {
    throw new AppError(
      "input.invalid",
      `文本过大（${(raw.byteLength / (1024 * 1024)).toFixed(1)} MB，上限 ${Math.round(opts.maxBytes / (1024 * 1024))} MB）`,
      { bytes: raw.byteLength, maxBytes: opts.maxBytes },
    );
  }
  if (raw.length >= 2) {
    if (raw[0] === 0xff && raw[1] === 0xfe) {
      return {
        text: cleanInvisibleChars(new TextDecoder("utf-16le").decode(raw.subarray(2))),
        encoding: "utf-16le",
      };
    }
    if (raw[0] === 0xfe && raw[1] === 0xff) {
      return {
        text: cleanInvisibleChars(new TextDecoder("utf-16be").decode(raw.subarray(2))),
        encoding: "utf-16be",
      };
    }
  }
  const hasUtf8Bom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  try {
    return {
      text: cleanInvisibleChars(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
      encoding: hasUtf8Bom ? "utf-8-bom" : "utf-8",
    };
  } catch {
    // 尝试严格 GB18030，并防 Big5 误解
  }

  const big5Mode = opts?.big5Mode ?? "reject";
  try {
    const gbText = new TextDecoder("gb18030", { fatal: true }).decode(raw);
    const { total, ratio } = commonHanRatio(gbText);
    if (big5Mode !== "ignore" && total >= 20 && ratio < 0.25) {
      const recovered = trySparseUtf8Recovery(raw);
      if (recovered !== undefined) {
        return { text: recovered, encoding: "utf-8-recovered" };
      }
      let big5Decoded: string | undefined;
      try {
        big5Decoded = new TextDecoder("big5", { fatal: true }).decode(raw);
      } catch {
        big5Decoded = undefined;
      }
      if (big5Decoded !== undefined) {
        if (big5Mode === "decode") {
          return { text: cleanInvisibleChars(big5Decoded), encoding: "big5" };
        }
        throw new AppError(
          "storage.format_unsupported",
          `无法可靠解码文本（GB18030 常用汉字占比仅 ${(ratio * 100).toFixed(1)}%，疑似 Big5 编码，请先转为 UTF-8）`,
          { suspectedEncoding: "big5", commonHanRatio: Number(ratio.toFixed(3)) },
        );
      }
    }
    return {
      text: cleanInvisibleChars(gbText),
      encoding: "gb18030",
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
  }

  const recovered = trySparseUtf8Recovery(raw);
  if (recovered !== undefined) {
    return { text: recovered, encoding: "utf-8-recovered" };
  }

  return {
    text: cleanInvisibleChars(new TextDecoder("gb18030").decode(raw)),
    encoding: "gb18030",
  };
}
