/** 备份进程管理与路径包含守卫。 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { isPathInside } from "@zhizhang/core/fs";
import type { HostPlatform } from "../platform.js";

export function createBackupController(opts: {
  getRoot(): string;
  sessionsRoot?: string;
  backupScriptPath: string;
  host: HostPlatform;
  clock: Clock;
  onDone(): void;
}) {
  let backupController: AbortController | undefined;

  return {
    async start(output: string, includeSessions = false) {
      if (backupController) throw new AppError("gate.denied", "已有备份正在进行");
      const root = opts.getRoot();
      const realRoot = await fs.realpath(root).catch(() => path.resolve(root));
      const realOut = await fs.realpath(output).catch(() => path.resolve(output));
      if (isPathInside(realRoot, realOut) || isPathInside(realOut, realRoot)) {
        throw new AppError("input.invalid", "备份位置不能与写作文件夹互相包含", {
          field: "output",
        });
      }
      const stamp = opts.clock.iso().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
      const nonce = randomBytes(3).toString("hex");
      const dir = path.join(output, `zhizhang-backup-${stamp}-${nonce}`);
      if (backupController) throw new AppError("gate.denied", "已有备份正在进行");
      const controller = new AbortController();
      backupController = controller;
      try {
        const sources = [root];
        if (includeSessions) {
          if (opts.host.kind === "web") throw new AppError("gate.denied", "仅桌面端可备份本机会话");
          if (!opts.sessionsRoot) throw new AppError("input.not_found", "未配置会话目录");
          const sessions = await fs.realpath(opts.sessionsRoot);
          if (!isPathInside(realRoot, sessions)) sources.push(sessions);
        }
        await opts.host.runBackup(
          opts.backupScriptPath,
          [
            ...sources.flatMap((source) => ["--source", source]),
            "--include-recovery",
            "--output",
            dir,
          ],
          controller.signal,
        );
        opts.onDone();
        return opts.host.kind === "web"
          ? { dir: path.basename(dir), sources: [path.basename(root)] }
          : { dir, sources };
      } finally {
        backupController = undefined;
      }
    },
    cancel() {
      backupController?.abort();
    },
  };
}
