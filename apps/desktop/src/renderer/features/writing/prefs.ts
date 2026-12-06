/**
 * 浏览器本地视图偏好（非作者创作数据）：读写均采用容错模式，存储受限时静默回退。
 */
const PREFIX = "zhizhang:";

export const PREF = {
  work: "lastWork",
  chapter: "lastChapter",
  ttRoot: "toutiaoRoot",
  ttArticle: "toutiaoArticle",
  agentDraft: "agentDraft:",
  dockWidth: "dockWidth",
} as const;

export function readPref(key: string, fallback = ""): string {
  try {
    const value = window.localStorage.getItem(PREFIX + key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writePref(key: string, value: unknown): void {
  try {
    const next = value == null ? "" : String(value);
    if (window.localStorage.getItem(PREFIX + key) === next) return;
    if (next) window.localStorage.setItem(PREFIX + key, next);
    else window.localStorage.removeItem(PREFIX + key);
  } catch {
    /* storage unavailable */
  }
}
