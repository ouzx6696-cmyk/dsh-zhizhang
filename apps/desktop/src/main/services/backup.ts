/** 备份进程管理与路径包含守卫。 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { normalizePathKey } from "@zhizhang/core/fs";
import type { HostPlatform } from "../platform.js";

function isContained(parentDir: string, childPath: string): boolean {
  const rel = path.relative(normalizePathKey(parentDir), normalizePathKey(childPath));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

export function createBackupController(opts: {
  getRoot(): string;
  backupScriptPath: string;
  host: HostPlatform;
  clock: Clock;
  onDone(): void;
}) {
  let backupController: AbortController | undefined;

  return {
    async start(output: string) {
      if (backupController) throw new AppError("gate.denied", "已有备份正在进行");
      const root = opts.getRoot();
      const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
      const realOut = await fs.realpath(output).catch(() => path.resolve(output));
      if (isContained(realRoot, realOut) || isContained(realOut, realRoot)) {
        throw new AppError("input.invalid", "备份位置不能与写作文件夹互相包含", {
          field: "output",
        });
      }
      const stamp = opts.clock.iso().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
      const nonce = randomBytes(3).toString("hex");
      const dir = path.join(output, `zhizhang-backup-${stamp}-${nonce}`);
      const existedBefore = await fs
        .lstat(dir)
        .then(() => true)
        .catch(() => false);
      const controller = new AbortController();
      backupController = controller;
      try {
        await opts.host.runBackup(
          opts.backupScriptPath,
          ["--source", root, "--output", dir],
          controller.signal,
        );
        opts.onDone();
        return opts.host.kind === "web"
          ? { dir: path.basename(dir), sources: [path.basename(root)] }
          : { dir, sources: [root] };
      } catch (err) {
        const existsErr = err instanceof Error && /\bEEXIST\b|already exists/i.test(err.message);
        if (!existedBefore && !existsErr) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
        throw err;
      } finally {
        backupController = undefined;
      }
    },
    cancel() {
      backupController?.abort();
    },
  };
}
