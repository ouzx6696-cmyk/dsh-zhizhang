import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { withTempDir } from "../../support/fixtures.mjs";
import { REPO_ROOT } from "../../support/harness.mjs";

const execFileAsync = promisify(execFile);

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

    const backupScript = path.join(REPO_ROOT, "scripts/backup.mjs");
    await execFileAsync(process.execPath, [backupScript, "--source", src, "--output", dest], {
      cwd: REPO_ROOT,
    });
    await execFileAsync(process.execPath, [backupScript, "--verify", dest], {
      cwd: REPO_ROOT,
    });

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
        backupScript,
        "--source",
        path.join(src, "sub"),
        "--output",
        src,
      ]),
    );
  });
});

test("完整备份演练：工作区与会话分根，恢复副本核对摘要，源目录不变", async () => {
  await withTempDir("zz-rehearse-", async (dir) => {
    const run = (...args) =>
      execFileAsync(process.execPath, [path.join(REPO_ROOT, "scripts", "backup.mjs"), ...args]);
    const roots = ["works", "sessions"].map((name) => path.join(dir, name));
    const backup = path.join(dir, "backup"),
      copy = path.join(dir, "recovered");
    const entries = [
      "book/chapters/ch-001.md",
      "book/.journal/conflict.json",
      "book/.zhizhang/merge/pending.json",
      ".zhizhang/trash/旧稿.md",
      ".zhizhang/drafts/未保存.json",
      "skills/demo/SKILL.md",
    ];
    for (const [index, root] of roots.entries()) {
      for (const entry of index ? ["conversation.json"] : entries) {
        const file = path.join(root, entry);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "样本：" + entry);
      }
    }
    await run("--include-recovery", "--source", roots[0], "--source", roots[1], "--output", backup);
    await run("--verify", backup);
    await fs.cp(backup, copy, { recursive: true, force: false, errorOnExist: true });
    await run("--verify", copy);
    for (const entry of entries)
      assert.equal(await fs.readFile(path.join(copy, "root-1", entry), "utf8"), "样本：" + entry);
    assert.equal(
      await fs.readFile(path.join(copy, "root-2", "conversation.json"), "utf8"),
      "样本：conversation.json",
    );
    await fs.writeFile(path.join(copy, "root-1", entries[3]), "变更");
    await assert.rejects(run("--verify", copy), /校验失败/);
    assert.equal(await fs.readFile(path.join(roots[0], entries[3]), "utf8"), "样本：" + entries[3]);
    await run("--verify", backup);
  });
});
