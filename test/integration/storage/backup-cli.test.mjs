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
