/**
 * 外壳断点：与 CSS 四档断点同一口径（`packages/ui/src/tokens/component.css` 顶部注释，`[G-css-bp]` 守卫）。
 * Fluid ≥ 1680 / Wide ≥ 1440 / Standard 1200–1439 / Compact 960–1199 / Narrow < 960。
 */
export const BREAKPOINTS = {
  fluid: 1680,
  wide: 1440,
  standard: 1200,
  compact: 960,
} as const;

export function viewportWidth(): number {
  return typeof window === "undefined" ? BREAKPOINTS.wide : window.innerWidth;
}

/** Narrow 档（< 960px）：左右抽屉独立展开，同一时间只开一侧。 */
export function isNarrowViewport(width = viewportWidth()): boolean {
  return width < BREAKPOINTS.compact;
}

/** Compact 及以下（< 1200px）：右栏伴写面板改为覆盖式抽屉。 */
export function isCompactViewport(width = viewportWidth()): boolean {
  return width < BREAKPOINTS.standard;
}

/** Narrow 档默认收起书架，把宽度留给稿纸。 */
export function defaultShelfOpen(width = viewportWidth()): boolean {
  return width >= BREAKPOINTS.compact;
}
