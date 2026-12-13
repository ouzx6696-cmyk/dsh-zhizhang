// node --import ./test/support/register-ts.mjs test/support/storage-bench.mjs
// Repeat in separate processes and compare medians. No delays or wall-clock limits gate CI.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { commands } from "@zhizhang/fanqie";
import { serializeChapterMarkdown } from "../../packages/fanqie/src/domain/chapter.ts";
import { inspectWorkCommand } from "../../packages/fanqie/src/commands/inspect.ts";
import { listTargets } from "../../apps/desktop/src/main/services/targets.ts";
import { withTempDir } from "./fixtures.mjs";

const id = (i) => "ch-" + String(i).padStart(4, "0");
const chapter = (i) =>
  serializeChapterMarkdown({
    meta: { id: id(i), title: "第" + i + "章", status: "drafting", revision: "rev-000" },
    body: "风雪归途。".repeat(400) + "000",
  });
const results = { node: process.version };
const original = { stat: fs.stat, readdir: fs.readdir, readFile: fs.readFile };
let io = {};
let pending = 0;
const tracker = monitorEventLoopDelay({ resolution: 5 });
async function measure(name, attempts, op) {
  const rows = [];
  for (let n = 0; n < attempts; n++) {
    io = { stat: 0, readdir: 0, readFile: 0, peak: 0 };
    const t = performance.now();
    await op();
    rows.push({ ms: +(performance.now() - t).toFixed(2), ...io });
  }
  const sorted = rows.map((r) => r.ms).sort((a, b) => a - b);
  results[name] = {
    n: attempts,
    first: rows[0],
    median: sorted[Math.floor(attempts / 2)],
    p95: sorted[Math.ceil(attempts * 0.95) - 1],
  };
}
await withTempDir("zz-storage-bench-", async (dir) => {
  const book = path.join(dir, "book");
  const put = async (work, i) =>
    fs.writeFile(path.join(work, "chapters", id(i) + ".md"), chapter(i));
  await commands.createWork(book, { id: "book", title: "千章基准" });
  for (let i = 1; i <= 1000; i++) await put(book, i);
  const roots = { fanqie: path.join(dir, "works"), toutiao: path.join(dir, "articles") };
  for (const root of Object.values(roots)) await fs.mkdir(root);
  for (let j = 0; j < 20; j++) {
    const work = path.join(roots.fanqie, "book-" + j);
    await commands.createWork(work, { id: "book-" + j, title: "书架样本 " + j });
    for (let i = 1; i <= 64; i++) await put(work, i);
  }
  try {
    for (const key of Object.keys(original))
      fs[key] = async (...args) => {
        const input = String(args[0]);
        if (
          !input.endsWith(path.sep + "chapters") &&
          !input.includes(path.sep + "chapters" + path.sep)
        )
          return original[key](...args);
        io[key]++;
        pending++;
        io.peak = Math.max(io.peak, pending);
        try {
          return await original[key](...args);
        } finally {
          pending--;
        }
      };
    const list = async () => assert.equal((await commands.listChapters(book)).length, 1000);
    tracker.enable();
    await sleep(12);
    await measure("initial1k", 1, list);
    await sleep(12);
    tracker.disable();
    results.initialMaxLoopDelayMs = +(tracker.max / 1e6).toFixed(2);
    await measure("warm1k", 11, list);
    await measure("inspectOne", 11, async () => {
      const out = await inspectWorkCommand(book, { chapterIds: [id(970)] });
      assert.equal(out.chapterCount, 1);
      assert.deepEqual([...out.changedIds, ...out.failedIds], []);
    });
    const shelf = async () => {
      const items = await listTargets(roots);
      assert.equal(items.length, 20);
      assert.ok(items.every((row) => row.chapterCount === 64));
    };
    await measure("shelfInitial", 1, shelf);
    await measure("shelfWarm", 11, shelf);
    results.maxRssMiB = +(process.resourceUsage().maxRSS / 1024).toFixed(1);
  } finally {
    Object.assign(fs, original);
    tracker.disable();
  }
});
console.log(JSON.stringify(results));
