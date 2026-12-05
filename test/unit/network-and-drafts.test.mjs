import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { importBundle } from "../support/bundle.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const execFileAsync = promisify(execFile);
const { clearDraftFile, createNodeDraftBackend, readDraftFile, writeDraftFile } = await importTs(
  "packages/workbench/src/editor/drafts-node.ts",
);
const desk = await importBundle("test/support/desktop-entry.ts");

test("decodeSourceBytes 正确解码 UTF-8 与 GBK/GB18030 字节流", () => {
  const utf8 = Buffer.from("县城菜市场的账本记录", "utf8");
  assert.equal(desk.decodeSourceBytes(utf8, "text/html; charset=utf-8"), "县城菜市场的账本记录");

  const gbkBytes = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
  assert.equal(desk.decodeSourceBytes(gbkBytes, "text/html; charset=gb2312"), "你好");
  assert.equal(desk.decodeSourceBytes(gbkBytes, "text/html"), "你好");
});

test("extractReadableText 剔除导航与脚本噪音并保留段落换行与 HTML 实体", () => {
  const html = `
    <html>
      <head><style>.nav{display:none}</style><script>alert("noise")</script></head>
      <body>
        <nav><a href="/">首页</a></nav>
        <article>
          <h1>菜场三笔账</h1>
          <p>第一段&ldquo;成本&rdquo;核算&amp;对比。</p>
          <p>第二段换行<br/>继续说明&#65;。</p>
        </article>
        <footer>版权声明</footer>
      </body>
    </html>
  `;
  assert.equal(
    desk.extractReadableText(html),
    "菜场三笔账\n第一段“成本”核算&对比。\n第二段换行\n继续说明A。",
  );
});

test("assertPublicEndpoint blocks Teredo, ORCHID, IPv4-compatible IPv6, and TEST-NET SSRF targets", async () => {
  for (const blocked of [
    "http://127.0.0.1:8080/a",
    "http://169.254.169.254/latest/meta-data",
    "http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/",
    "http://[2001:20::1]/",
    "http://[::127.0.0.1]/",
    "http://192.0.2.1/api",
  ]) {
    await assert.rejects(
      () => desk.assertPublicEndpoint(blocked),
      (err) => desk.isAppError(err, "input.invalid"),
      `Expected SSRF block for ${blocked}`,
    );
  }
});

test("workbench Node 后端以原子写入保存草稿且 writeDraftFile 支持可注入时钟", async () => {
  await withTempDir("zhizhang-draft-", async (dir) => {
    const backend = createNodeDraftBackend();
    const fixedClock = () => 1700000000000;

    const savedAt = await writeDraftFile(dir, "ch-001", "第一章初稿", "rev-0", backend, fixedClock);
    assert.equal(savedAt, 1700000000000);

    const loaded = await readDraftFile(dir, "ch-001", backend);
    assert.ok(loaded !== null);
    assert.equal(loaded.text, "第一章初稿");
    assert.equal(loaded.baseRevision, "rev-0");
    assert.equal(loaded.savedAt, 1700000000000);

    const files = await fs.readdir(path.join(dir, ".zhizhang", "drafts"));
    assert.equal(
      files.some((name) => name.endsWith(".tmp")),
      false,
    );

    await clearDraftFile(dir, "ch-001", backend);
    assert.equal(await readDraftFile(dir, "ch-001", backend), null);
  });
});

test("scripts/backup.mjs creates verified backups, checks containment, and does not create symlinks on disk", async () => {
  await withTempDir("zhizhang-backup-unit-", async (dir) => {
    const src = path.join(dir, "workspace");
    const dest = path.join(dir, "backup-out");
    await fs.mkdir(src, { recursive: true });
    await fs.mkdir(path.join(src, ".zhizhang", "trash"), { recursive: true });
    await fs.mkdir(path.join(src, ".zhizhang", "drafts"), { recursive: true });
    await fs.writeFile(path.join(src, ".zhizhang", "trash", "old.md"), "trash", "utf8");
    await fs.writeFile(path.join(src, ".zhizhang", "drafts", "tmp.json"), "{}", "utf8");
    await fs.writeFile(path.join(src, ".zhizhang", "index.sqlite"), "sqlite", "utf8");
    await fs.writeFile(path.join(src, ".zhizhang", "index.sqlite-wal"), "wal", "utf8");
    await fs.writeFile(path.join(src, "note.md"), "# 笔记\n内容\n", "utf8");
    const linkTarget = path.join(dir, "outside.txt");
    await fs.writeFile(linkTarget, "secret", "utf8");
    let createdSymlink = false;
    try {
      await fs.symlink(linkTarget, path.join(src, "ext-link.txt"));
      createdSymlink = true;
    } catch (err) {
      if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
    }

    await execFileAsync(
      process.execPath,
      ["scripts/backup.mjs", "--source", src, "--output", dest],
      {
        cwd: process.cwd(),
      },
    );
    await execFileAsync(process.execPath, ["scripts/backup.mjs", "--verify", dest], {
      cwd: process.cwd(),
    });

    // 回收站、草稿暂存与索引侧车不应进入备份目录
    await assert.rejects(() => fs.lstat(path.join(dest, "root-1", ".zhizhang", "trash")));
    await assert.rejects(() => fs.lstat(path.join(dest, "root-1", ".zhizhang", "drafts")));
    await assert.rejects(() => fs.lstat(path.join(dest, "root-1", ".zhizhang", "index.sqlite")));
    await assert.rejects(() =>
      fs.lstat(path.join(dest, "root-1", ".zhizhang", "index.sqlite-wal")),
    );

    if (createdSymlink) {
      await assert.rejects(() => fs.lstat(path.join(dest, "root-1", "ext-link.txt")));
      const manifest = JSON.parse(
        await fs.readFile(path.join(dest, "zhizhang-backup-manifest.json"), "utf8"),
      );
      assert.equal(
        manifest.roots[0].entries.some((e) => e.path === "ext-link.txt" && e.type === "symlink"),
        true,
      );
    }

    await assert.rejects(() =>
      execFileAsync(process.execPath, [
        "scripts/backup.mjs",
        "--source",
        path.join(src, "sub"),
        "--output",
        src,
      ]),
    );
  });
});
