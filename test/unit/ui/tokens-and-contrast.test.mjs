import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { WINDOW_BACKGROUND } from "../../../packages/ui/src/tokens/tokens.ts";
import { REPO_ROOT } from "../../support/harness.mjs";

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

test("main-process window background matches palette tokens and all surfaces meet WCAG AA contrast", () => {
  const palette = fs.readFileSync(
    path.join(REPO_ROOT, "packages/ui/src/tokens/palette.css"),
    "utf8",
  );
  const semantic = fs.readFileSync(
    path.join(REPO_ROOT, "packages/ui/src/tokens/semantic.css"),
    "utf8",
  );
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

  // 防止日间 :root 块排在 [data-theme="night"] 之后以同权重 (0,1,0) 覆盖夜间松烟暗房令牌
  const dayRootIdx = semantic.indexOf(":root,");
  const nightBlockIdx = semantic.indexOf('[data-theme="night"]');
  assert.ok(
    dayRootIdx >= 0 && nightBlockIdx > dayRootIdx,
    "[data-theme=night] 必须位于 :root 之后",
  );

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
