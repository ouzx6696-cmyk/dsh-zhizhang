/** 备份进程管理与路径包含守卫。 */
import fs from "node:fs/promises";
import path from "node:path";
import { type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import type { HostPlatform } from "../platform.js";

function isContained(parentDir: string, childPath: string): boolean {
  const p =
    process.platform === "win32" ? path.resolve(parentDir).toLowerCase() : path.resolve(parentDir);
  const c =
    process.platform === "win32" ? path.resolve(childPath).toLowerCase() : path.resolve(childPath);
  const rel = path.relative(p, c);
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
      const stamp = opts.clock.iso().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
      const dir = path.join(output, `zhizhang-backup-${stamp}`);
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
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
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
