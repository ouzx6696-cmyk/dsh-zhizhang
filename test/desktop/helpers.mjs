import { createRequire } from "node:module";

function loadAxeBuilder() {
  for (const base of [
    new URL("../../apps/desktop/package.json", import.meta.url),
    import.meta.url,
  ]) {
    try {
      const mod = createRequire(base)("@axe-core/playwright");
      return mod.default ?? mod.AxeBuilder ?? mod;
    } catch {
      // Try next resolution root.
    }
  }
  throw new Error("Unable to resolve @axe-core/playwright from apps/desktop or repository root");
}

const AxeBuilder = loadAxeBuilder();

export function attachPageErrorGuard(page, pageErrors) {
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
}

export async function ensureDockOpen(page, expect) {
  const tid = (id) => page.getByTestId(id);
  if (
    !(await tid("agent-panel")
      .isVisible()
      .catch(() => false))
  ) {
    if (
      await tid("inspector-tab-assistant")
        .isVisible()
        .catch(() => false)
    ) {
      await tid("inspector-tab-assistant").click();
    } else {
      await tid("dock-toggle").click();
    }
  }
  await expect(tid("agent-panel")).toBeVisible();
}

export async function ensureShelfOpen(page, expect) {
  const tid = (id) => page.getByTestId(id);
  if (
    !(await tid("rail-shelf")
      .isVisible()
      .catch(() => false))
  ) {
    await tid("shelf-toggle").click();
  }
  await expect(tid("rail-shelf")).toBeVisible();
}

export async function dismissCompactDockOverlay(page, expect) {
  const backdrop = page.locator(".zz-dock-backdrop");
  if (await backdrop.isVisible().catch(() => false)) {
    await page.getByTestId("dock-close").click();
    await expect(backdrop).toBeHidden();
  }
}

export async function assertAxeClean(page, expect) {
  const results = await new AxeBuilder({ page }).setLegacyMode(true).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(severe, JSON.stringify(severe, null, 2)).toEqual([]);
}
