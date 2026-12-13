/** 备份进程管理；作品根按目录扫描，会话只选取独立的 SQLite 快照。 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { type Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { isPathInside } from "@zhizhang/core/fs";
import type { HostPlatform } from "../platform.js";

export function createBackupController(opts: {
  getRoot(): string;
  stateDbPath: string;
  backupScriptPath: string;
  host: HostPlatform;
  clock: Clock;
  onDone(): void;
}) {
  let backupController: AbortController | undefined;

  return {
    async start(output: string, includeSessions = false) {
      if (backupController) throw new AppError("gate.denied", "已有备份正在进行");
      if (includeSessions && opts.host.kind === "web")
        throw new AppError("gate.denied", "仅桌面端可备份本机会话");
      const root = opts.getRoot();
      if (!root || !output) throw new AppError("input.invalid", "请指定写作文件夹和备份位置");
      const controller = new AbortController();
      backupController = controller;
      const assertActive = () => {
        if (controller.signal.aborted) throw new AppError("run.stopped", "备份已取消");
      };
      try {
        const [realRoot, realOut, stateRoot] = await Promise.all([
          fs.realpath(root),
          fs.realpath(output),
          fs.realpath(path.dirname(opts.stateDbPath)),
        ]);
        if (isPathInside(realRoot, realOut) || isPathInside(realOut, realRoot)) {
          throw new AppError("input.invalid", "备份位置不能与写作文件夹互相包含", {
            field: "output",
          });
        }
        if (isPathInside(realRoot, stateRoot) || isPathInside(stateRoot, realRoot)) {
          throw new AppError("input.invalid", "写作文件夹与应用状态目录不得重叠，请先分开存放");
        }
        const stamp = opts.clock.iso().replace(/[-:.]/g, "").replace("T", "-").replace("Z", "");
        const nonce = randomBytes(3).toString("hex");
        const dir = path.join(realOut, `zhizhang-backup-${stamp}-${nonce}`);
        const sources = [realRoot];
        const args = ["--source", realRoot, "--include-recovery", "--output", dir];
        if (includeSessions) {
          // 初次使用时数据库尚不存在。由子进程单独声明 empty，不复制状态目录。
          const dbPath = path.join(stateRoot, path.basename(opts.stateDbPath));
          args.push("--state-db", dbPath, "--allow-empty-state");
          sources.push(dbPath);
        }
        assertActive();
        await opts.host.runBackup(opts.backupScriptPath, args, controller.signal);
        assertActive();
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
