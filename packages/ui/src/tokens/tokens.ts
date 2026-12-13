export type ThemeMode = "night" | "day";
export type SemanticTone = "decide" | "run" | "ok" | "warn" | "bad" | "neutral";
export type FontMode = "serif" | "sans";
export type LayoutScaleMode = "fluid" | "zoom" | "off";

/**
 * 主进程窗口首帧底色（BrowserWindow 读不到 CSS 变量）。必须与 palette.css 的
 * `--zz-raw-night-bg` / `--zz-raw-day-bg` 一致，test/unit/ui/tokens-and-contrast.test.mjs 会核对。
 */
export const WINDOW_BACKGROUND = { dark: "#171c1b", light: "#f3f1e9" } as const;
