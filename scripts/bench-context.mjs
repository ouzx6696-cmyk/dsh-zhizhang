// Offline paired regression set. No model connections, user files or paid requests.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { commands, fanqieTools } from "@zhizhang/fanqie";
import { asOfBible } from "../packages/fanqie/src/bible/view.ts";
import { executeTool } from "@zhizhang/core/tool";
import { closeAllIndexDbs } from "@zhizhang/core/index-db";
import { withTempDir } from "../test/support/fixtures.mjs";
import { createTestToolContext } from "../test/support/harness.mjs";

const fixtures = [
  ["客栈", "铜钥匙在柜台", "钥匙早已融化"],
  ["家书", "信封里有干花", "院外停着马车"],
  ["社区", "午餐降到十二元", "老板准备停业"],
];
const rows = [];
for (const [title, summary, future] of fixtures)
  await withTempDir("zz-eval-", async (root) => {
    const work = path.join(root, "book");
    try {
      await commands.createWork(work, { id: "eval", title, grade: "standard" });
      const ctx = createTestToolContext(root, {
        role: "lead",
        target: { mode: "fanqie", path: work },
      });
      const tool = fanqieTools("lead", ctx.target).find((t) => t.name === "context_build");
      const chapterId = "ch-001";
      const doc = await commands.saveChapter(work, { chapterId, title, body: "午后，下起了雨。" });
      await commands.saveChapter(work, { chapterId: "ch-003", title: "翌日", body: future });
      const file = path.join(work, "bible", "bible.json");
      const bible = JSON.parse(await fs.readFile(file, "utf8"));
      bible.chapters = [
        {
          chapter: chapterId,
          position: 1,
          revision: doc.meta.revision,
          summary,
          handoff: { ending: "落雨", openQuestions: [], positions: {}, carried: [] },
          hook: "敲门",
          emotion: "平静",
        },
      ];
      await fs.writeFile(file, JSON.stringify(bible));
      const read = async () => {
        const result = await executeTool(tool, { chapterId: "ch-002", renderText: true }, ctx);
        assert.ok(result.ok, result.message);
        return { text: result.prefixText + result.suffixText, estimate: result.estimate };
      };
      const before = await read();
      await commands.saveChapter(work, {
        chapterId,
        expectedRevision: doc.meta.revision,
        body: "天气晴朗。",
      });
      const after = await read();
      const slice = asOfBible(
        {
          ...bible,
          knowledge: [
            {
              since: 1,
              holder: "旁观者",
              level: "知情",
              fact: future,
              evidence: { chapter: 3, quote: future, located: true },
            },
          ],
        },
        2,
      );
      rows.push({
        recall: before.text.includes(summary),
        stale: after.text.includes(summary),
        futureProse: before.text.includes(future) || after.text.includes(future),
        futureEvidence: slice.knowledge.length > 0,
        estimate: before.estimate,
      });
    } finally {
      closeAllIndexDbs();
    }
  });
console.log(
  JSON.stringify(
    {
      fixture: createHash("sha256").update(JSON.stringify(fixtures)).digest("hex"),
      rows,
      modelCalls: 0,
      firstTokenMs: null,
      cost: null,
      adoption: null,
      rework: null,
    },
    null,
    2,
  ),
);
