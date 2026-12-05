/**
 * E2E 页面级不变量检查：在每条端到端用例结束后断言同一时刻不存在意外重复的可见 data-testid。
 */
import { expect } from "@playwright/test";

const REPEATABLE_TEST_IDS = new Set([
  "agent-message",
  "agent-thinking",
  "agent-tools",
  "agent-citation",
  "agent-skill-badge",
  "agent-fork-btn",
  "agent-proposal",
  "proposal-confirm",
  "proposal-dismiss",
  "proposal-payload-toggle",
  "proposal-payload-preview",
  "agent-artifact",
  "agent-artifact-open",
  "agent-subagent",
  "chapter-row",
  "article-row",
  "board-row",
  "hub-card",
  "source-item",
  "chapter-item",
]);

export async function assertNoDuplicateTestIds(page) {
  const counts = await page.evaluate(() => {
    const out = {};
    for (const el of document.querySelectorAll("[data-testid]")) {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (el.getClientRects().length === 0) continue;
      const id = el.getAttribute("data-testid") || "";
      if (!id) continue;
      out[id] = (out[id] || 0) + 1;
    }
    return out;
  });
  const dupes = Object.entries(counts)
    .filter(([id, count]) => count > 1 && !REPEATABLE_TEST_IDS.has(id))
    .map(([id, count]) => `${id}×${count}`);
  expect(dupes, `发现重复可见 data-testid: ${dupes.join(", ")}`).toEqual([]);
}
