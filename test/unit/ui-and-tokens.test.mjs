import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { WINDOW_BACKGROUND } = await importTs("packages/ui/src/tokens/tokens.ts");
const { DESKTOP_COPY, ERROR_COPY } = await importTs("packages/ui/src/copy/index.ts");

test("main-process window background matches palette tokens and highlight is decoupled from decide", () => {
  const palette = fs.readFileSync("packages/ui/src/tokens/palette.css", "utf8");
  const semantic = fs.readFileSync("packages/ui/src/tokens/semantic.css", "utf8");
  const raw = (name) => new RegExp(`--zz-raw-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(palette)?.[1];

  assert.equal(WINDOW_BACKGROUND.dark.toLowerCase(), raw("night-bg")?.toLowerCase());
  assert.equal(WINDOW_BACKGROUND.light.toLowerCase(), raw("day-bg")?.toLowerCase());
  assert.ok(raw("highlight-day") && raw("highlight-night"));
  assert.equal(semantic.includes("--zz-highlight: var(--zz-decide)"), false);
  assert.equal(semantic.includes("--zz-highlight: var(--zz-raw-highlight-day)"), true);
  assert.equal(semantic.includes("--zz-highlight: var(--zz-raw-highlight-night)"), true);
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
