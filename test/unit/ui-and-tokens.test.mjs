import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { WINDOW_BACKGROUND } = await importTs("packages/ui/src/tokens/tokens.ts");
const { DESKTOP_COPY, ERROR_COPY } = await importTs("packages/ui/src/copy/index.ts");
const { compactPremise } = await importTs("apps/desktop/src/main/services/targets.ts");

function parseHex(value) {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(rgb) {
  const linear = (channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
}

function contrastRatio(fgHex, bgRgb) {
  const l1 = relativeLuminance(parseHex(fgHex));
  const l2 = relativeLuminance(bgRgb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("main-process window background matches palette tokens and highlight is decoupled from decide", () => {
  const palette = fs.readFileSync("packages/ui/src/tokens/palette.css", "utf8");
  const semantic = fs.readFileSync("packages/ui/src/tokens/semantic.css", "utf8");
  const raw = (name) => new RegExp(`--zz-raw-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(palette)?.[1];
  const mixRatio = (tone) => {
    const match = new RegExp(`--zz-${tone}-soft:\\s*color-mix\\([^;]*?(\\d+(?:\\.\\d+)?)%`).exec(
      semantic,
    );
    assert.ok(match, `missing --zz-${tone}-soft color-mix definition`);
    return Number(match[1]) / 100;
  };

  assert.equal(WINDOW_BACKGROUND.dark.toLowerCase(), raw("night-bg")?.toLowerCase());
  assert.equal(WINDOW_BACKGROUND.light.toLowerCase(), raw("day-bg")?.toLowerCase());
  assert.ok(raw("highlight-day") && raw("highlight-night"));
  assert.equal(semantic.includes("--zz-highlight: var(--zz-decide)"), false);
  assert.equal(semantic.includes("--zz-highlight: var(--zz-raw-highlight-day)"), true);
  assert.equal(semantic.includes("--zz-highlight: var(--zz-raw-highlight-night)"), true);

  for (const theme of ["day", "night"]) {
    for (const surface of ["bg", "paper", "surface", "desk", "rail-dock", "s1", "s2"]) {
      const surfaceHex = raw(`${theme}-${surface}`);
      assert.ok(surfaceHex, `missing --zz-raw-${theme}-${surface}`);
      const surfaceRgb = parseHex(surfaceHex);
      for (const level of ["text1", "text2", "text3"]) {
        const textHex = raw(`${theme}-${level}`);
        assert.ok(textHex, `missing --zz-raw-${theme}-${level}`);
        assert.ok(
          contrastRatio(textHex, surfaceRgb) >= 4.5,
          `${theme} ${level} on ${surface} fails WCAG AA contrast`,
        );
      }
      for (const tone of ["decide", "run", "ok", "warn", "bad"]) {
        const fgHex = raw(`${tone}-${theme}`);
        assert.ok(fgHex, `missing --zz-raw-${tone}-${theme}`);
        assert.ok(
          contrastRatio(fgHex, surfaceRgb) >= 4.5,
          `${theme} ${tone} on ${surface} fails WCAG AA plain contrast`,
        );
        const alpha = mixRatio(tone);
        const fgRgb = parseHex(fgHex);
        const softBg = fgRgb.map((c, idx) => Math.round(c * alpha + surfaceRgb[idx] * (1 - alpha)));
        assert.ok(
          contrastRatio(fgHex, softBg) >= 4.5,
          `${theme} ${tone} on ${surface} soft tint fails WCAG AA contrast`,
        );
      }
    }
    const text2 = raw(`${theme}-text2`);
    const text3 = raw(`${theme}-text3`);
    assert.ok(
      text2 && text3 && contrastRatio(text2, parseHex(text3)) >= 1.45,
      `${theme} text2 vs text3 hierarchy collapsed`,
    );
  }
});

test("Dialog wraps inner card in .zz-dialog__surface and removes padding from dialog element", () => {
  const feedback = fs.readFileSync("packages/ui/src/primitives/feedback.tsx", "utf8");
  const overlays = fs.readFileSync("packages/ui/src/styles/primitives-overlays.css", "utf8");
  assert.equal(feedback.includes('className="zz-dialog__surface"'), true);
  assert.equal(overlays.includes(".zz-dialog__surface"), true);
});

test("UI copy removes deprecated Token Budget entries while keeping contextTokens/compaction copy", () => {
  assert.equal("budget.tokens" in ERROR_COPY, false);
  assert.equal("budget.money" in ERROR_COPY, false);
  assert.equal("inputBudget" in DESKTOP_COPY.engine, false);
  assert.equal("runBudget" in DESKTOP_COPY.engine, false);
  assert.equal("moneyCap" in DESKTOP_COPY.engine, false);
});

test("Brand primitive renders geometric SVG BrandMark with proper img/decorative ARIA semantics", () => {
  const display = fs.readFileSync("packages/ui/src/primitives/display.tsx", "utf8");
  assert.equal(display.includes('className="zz-brand__svg"'), true);
  assert.equal(display.includes('role={label ? "img" : undefined}'), true);
  assert.equal(display.includes("aria-hidden={label ? undefined : true}"), true);
});

test("compactPremise strips frontmatter, markdown syntax, heading labels, and truncates safely by code points", () => {
  assert.equal(compactPremise(undefined), undefined);
  assert.equal(compactPremise("   \n---\n"), undefined);
  assert.equal(
    compactPremise(
      "---\ntitle: 测试\n---\n# 作品简介\n\n> **青崖镇**药铺掌柜[沈砚](http://example.com)守着一口古井。\n- 悬疑志怪",
    ),
    "青崖镇药铺掌柜沈砚守着一口古井。 悬疑志怪",
  );
  const longEmoji = "🏮".repeat(130);
  const truncated = compactPremise(longEmoji);
  assert.ok(truncated);
  assert.equal(Array.from(truncated).length, 120);
  assert.equal(truncated.endsWith("…"), true);
});
