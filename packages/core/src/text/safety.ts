/** 浏览器安全的文本校验、正则转义与中文编码自动解码工具（零 node:* 依赖）。 */

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const UNSAFE_SEGMENT_RE = /[\\/:*?"<>|]/;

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

function stripBom(text: string): string {
  return text.startsWith("\ufeff") ? text.slice(1) : text;
}

export type TextEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "gb18030";

/** 自动识别 UTF-16LE/BE BOM、UTF-8 与 GB18030（兼容 GBK）解码文本字节流。 */
export function decodeTextBytes(raw: Uint8Array): { text: string; encoding: TextEncoding } {
  if (raw.length >= 2) {
    if (raw[0] === 0xff && raw[1] === 0xfe) {
      return {
        text: stripBom(new TextDecoder("utf-16le").decode(raw.subarray(2))),
        encoding: "utf-16le",
      };
    }
    if (raw[0] === 0xfe && raw[1] === 0xff) {
      return {
        text: stripBom(new TextDecoder("utf-16be").decode(raw.subarray(2))),
        encoding: "utf-16be",
      };
    }
  }
  const hasUtf8Bom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  try {
    return {
      text: stripBom(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
      encoding: hasUtf8Bom ? "utf-8-bom" : "utf-8",
    };
  } catch {
    return {
      text: stripBom(new TextDecoder("gb18030").decode(raw)),
      encoding: "gb18030",
    };
  }
}
