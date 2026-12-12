export {
  clipText,
  extractCjkCore,
  hasNormalizedQuote,
  locateQuote,
  normalizeQuoteWhitespace,
  type QuoteLocateResult,
  type QuoteLocateStatus,
} from "./grounding.js";
export {
  cleanInvisibleChars,
  decodeTextBytes,
  escapeRegExp,
  hasControlChars,
  isValidResourceSegment,
  isWindowsReservedName,
  normalizeFullwidthDigits,
  type DecodeTextOptions,
  type TextEncoding,
} from "./safety.js";
