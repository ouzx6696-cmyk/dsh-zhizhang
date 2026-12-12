import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { appendMessage, createConversationStore } from "@zhizhang/agent";
import { closeAllIndexDbs } from "@zhizhang/core/index-db";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { listArticleRowsCommand } from "../packages/toutiao/src/commands/article.ts";
import { createFakeClock } from "../test/support/clock.mjs";
import { withTempDir } from "../test/support/fixtures.mjs";

import { RULES_VERSION } from "../packages/toutiao/src/rules/constants.ts";
import { createRulesBridge } from "../packages/toutiao/src/rules/bridge.ts";
import { title, body, card } from "../test/support/article-sample.mjs";
async function measure(label, run) {
  const times = [];
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    await run(i);
    if (i) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(
    label,
    "median ms",
    times[5].toFixed(2),
    "p95 ms",
    times[Math.ceil(times.length * 0.95) - 1].toFixed(2),
    "rss MiB",
    (process.memoryUsage().rss / 1048576).toFixed(1),
  );
}

await withTempDir("zz-workflows-", async (root) => {
  const store = createConversationStore(
    path.join(root, "sessions"),
    createFakeClock(1700000000000),
  );
  const target = { mode: "fanqie", path: path.join(root, "book") };
  const articles = path.join(root, "articles");
  try {
    const conv = await store.create(target);
    let n = 0;
    const sample = path.join(root, "sample.json");
    await fs.writeFile(sample, JSON.stringify(card));
    const qa = await createRulesBridge().qa({
      text: "# " + title + "\n\n" + body,
      mode: "micro",
      card: sample,
    });
    assert.ok(qa.passed);
    for (const count of [100, 1000]) {
      for (; n < count; n++) {
        const id = "msg-" + n;
        const msg = { id, text: "风雪归途".repeat(100), at: n + 1 };
        appendMessage(
          conv,
          n % 2 ? { ...msg, role: "assistant", toolCalls: [] } : { ...msg, role: "user" },
        );
        const dir = path.join(articles, id);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "card.json"), JSON.stringify(card));
        await fs.writeFile(path.join(dir, "qa-report.json"), JSON.stringify(qa));
        await fs.writeFile(
          path.join(dir, "meta.json"),
          JSON.stringify({
            format: FORMAT_VERSION,
            id,
            genre: card.体裁,
            driver: card.主驱动,
            rulesVersion: RULES_VERSION,
            status: "初稿待改",
            history: [{ to: "初稿待改", at: String(n).padStart(4, "0") }],
          }),
        );
      }
      await measure("changed-" + count, async (i) => {
        conv.title = "标题" + i;
        await store.save(conv);
      });
      await measure("repeat-" + count, () => store.save(conv));
      const restored = await store.open(target, conv.id);
      assert.equal(restored.title, "标题11");
      assert.equal(Object.keys(restored.nodes).length, count);
      assert.equal((await store.list(target))[0].messages, count / 2);
      await measure("articles-" + count, async () => {
        const { rows } = await listArticleRowsCommand(articles);
        assert.equal(rows.length, count);
        assert.ok(rows.every((row) => row.title === title && row.qaScore === qa.overall));
        assert.equal(rows[0].id, "msg-" + (count - 1));
      });
    }
  } finally {
    closeAllIndexDbs();
  }
});
