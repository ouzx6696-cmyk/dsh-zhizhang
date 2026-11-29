import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION, formatTag, isReadableFormat } = await importTs(
  "packages/core/src/paths.ts",
);
const { readJson, loadRecentTargets } = await importTs("packages/core/src/fs/index.ts");
const { ArticleMetaSchema } = await importTs("packages/toutiao/src/storage/articles.ts");

test("format tag reads zhizhang/2.0 as the current format and rejects unknown tags", () => {
  assert.equal(FORMAT_VERSION, "zhizhang/3.0");
  assert.equal(formatTag("zhizhang/2.0"), FORMAT_VERSION);
  assert.equal(formatTag("zhizhang/3.0"), FORMAT_VERSION);
  assert.throws(() => formatTag("zhizhang/1.0"));
  assert.equal(isReadableFormat("zhizhang/2.0"), true);
  assert.equal(isReadableFormat("zhizhang/9.9"), false);
});

test("2.x recent targets and toutiao meta stay readable after the 3.0 upgrade", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zz-legacy-"));
  try {
    await fs.writeFile(
      path.join(dir, "recent.json"),
      JSON.stringify({
        format: "zhizhang/2.0",
        items: [{ mode: "fanqie", path: "/tmp/a", updatedAt: "2026-11-01T00:00:00Z" }],
      }),
    );
    const items = await loadRecentTargets({ ZHIZHANG_STATE_ROOT: dir });
    assert.equal(items.length, 1);

    const metaFile = path.join(dir, "meta.json");
    await fs.writeFile(
      metaFile,
      JSON.stringify({
        format: "zhizhang/2.0",
        id: "a1",
        genre: "快图文",
        driver: "资讯型",
        status: "初稿待改",
        rulesVersion: "4.0.0",
        history: [],
      }),
    );
    const meta = await readJson(metaFile, ArticleMetaSchema);
    assert.equal(meta.format, FORMAT_VERSION);
    assert.equal(meta.genre, "短图文");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
