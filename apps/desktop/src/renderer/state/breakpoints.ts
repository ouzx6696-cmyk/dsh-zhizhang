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

/** Compact 及以下：Agent 栏改为覆盖式抽屉。 */
export function isCompactViewport(width = viewportWidth()): boolean {
  return width < BREAKPOINTS.standard;
}

/**
 * Standard 档：书架、稿纸、Agent 栏三者放不下，书架与 Agent 栏最多同时常驻一个。
 * Compact 及以下 Agent 栏是覆盖抽屉，不挤占稿纸，不需要互斥。
 */
export function isPanelExclusive(width = viewportWidth()): boolean {
  return width >= BREAKPOINTS.standard && width < BREAKPOINTS.wide;
}

/** Narrow 档默认收起书架，把宽度留给稿纸。 */
export function defaultShelfOpen(width = viewportWidth()): boolean {
  return width >= BREAKPOINTS.compact;
}
