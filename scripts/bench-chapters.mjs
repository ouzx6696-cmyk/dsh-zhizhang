// Run from the repository root with node --import ./test/support/register-ts.mjs scripts/bench-chapters.mjs
import { serializeChapterMarkdown } from "../packages/fanqie/src/domain/chapter.ts";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { closeAllIndexDbs } from "@zhizhang/core/index-db";
import { createLockService } from "@zhizhang/core/lock";
import { createTestToolContext } from "../test/support/harness.mjs";
import { commands, fanqieTools } from "@zhizhang/fanqie";
import { createFakeClock } from "../test/support/clock.mjs";
import { withTempDir } from "../test/support/fixtures.mjs";

const { createWork, listChapters } = commands;

const id = (i) => "ch-" + String(i).padStart(4, "0");
const chapter = (i, revision) =>
  serializeChapterMarkdown({
    meta: {
      id: id(i),
      title: "第" + i + "章",
      status: "drafting",
      revision: "rev-" + String(revision).padStart(3, "0"),
    },
    body: "风雪归途。".repeat(400) + String(revision).padStart(3, "0"),
  });

for (const count of [100, 1000])
  await withTempDir("zh-chapters-", async (dir) => {
    const clock = createFakeClock(1700000000000);
    const work = path.join(dir, "book");
    await createWork(
      work,
      { id: "w-1k", title: "千章基准", grade: "economy" },
      createLockService(clock),
      clock,
    );
    const file = (i) => path.join(work, "chapters", id(i) + ".md");
    for (let i = 1; i <= count; i++) await fs.writeFile(file(i), chapter(i, 0));
    let revision = 0;
    const ctx = createTestToolContext(dir, { target: { mode: "fanqie", path: work } });
    const search = fanqieTools("lead", ctx.target).find((t) => t.name === "work_search");
    let scans = 0;
    const readdir = fs.readdir;
    fs.readdir = async (...args) => {
      if (args[0] === path.join(work, "chapters")) scans++;
      return readdir(...args);
    };
    async function measure(label, n, readonly = false, edit = false) {
      const times = [];
      scans = 0;
      for (let i = 0; i < n; i++) {
        if (edit) {
          await fs.writeFile(file(1), chapter(1, ++revision));
          const timestamp = 1700000000 + revision * 10;
          await fs.utimes(file(1), timestamp, timestamp);
        }
        const start = performance.now();
        if (label === "search") {
          const { hits } = await search.run(
            { scope: "chapters", query: "风雪归途", limit: 5 },
            ctx,
          );
          times.push(performance.now() - start);
          assert.deepEqual(
            hits.map((h) => h.chapterId),
            [1, 2, 3, 4, 5].map(id),
          );
          continue;
        }
        const rows = await listChapters(work, { readonly });
        times.push(performance.now() - start);
        assert.equal(rows.length, count);
        assert.equal(rows[0].id, id(1));
        assert.equal(rows.at(-1).id, id(count));
        assert.equal(rows[0].revision, (await commands.readChapter(work, id(1))).meta.revision);
      }
      times.sort((a, b) => a - b);
      console.log(
        label,
        count,
        n,
        "median ms",
        times[Math.floor(n / 2)].toFixed(2),
        "p95 ms",
        times[Math.ceil(n * 0.95) - 1].toFixed(2),
        "chapter scans/run",
        scans / n,
        "rss MiB",
        (process.memoryUsage().rss / 1048576).toFixed(1),
        "range",
        times[0].toFixed(2),
        times.at(-1).toFixed(2),
      );
    }
    try {
      await measure("initial", 1);
      await fs.stat(path.join(work, ".zhizhang", "index.sqlite"));
      await measure("warm", 11);
      await measure("search", 11);
      await measure("edit", 11, false, true);
      await measure("readonly", 11, true);
    } finally {
      fs.readdir = readdir;
      closeAllIndexDbs();
    }
  });
