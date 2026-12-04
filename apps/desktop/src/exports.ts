/** 导出用的 Word 文档打包（优先走 worker_threads，不阻塞 Electron 主线程事件循环）。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";
import { buildDocxBuffer } from "./docx-build.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const WORKER_TIMEOUT_MS = 60_000;

function packInWorker(workerPath: string, title: string, text: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { title, text } });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      cb();
    };
    timer = setTimeout(() => {
      finish(() => reject(new AppError("storage.io", "DOCX 打包超时（60 秒）")));
    }, WORKER_TIMEOUT_MS);
    timer.unref();
    worker.once("message", (msg: unknown) => {
      if (isRecord(msg) && msg.ok === true && msg.bytes instanceof Uint8Array) {
        const bytes = msg.bytes;
        finish(() => resolve(Buffer.from(bytes)));
      } else {
        const message =
          isRecord(msg) && typeof msg.message === "string" ? msg.message : "DOCX 打包失败";
        finish(() => reject(new AppError("storage.io", message)));
      }
    });
    worker.once("error", (err) => {
      finish(() => reject(new AppError("storage.io", err.message)));
    });
    worker.once("exit", (code) => {
      finish(() =>
        reject(new AppError("storage.io", `DOCX 打包工作线程异常退出（${code}）`, { code })),
      );
    });
  });
}

export async function wordDocument(title: string, text: string): Promise<Buffer> {
  const rawWorkerPath = path.join(here, "docx-worker.js");
  const workerPath = rawWorkerPath.includes(".asar")
    ? rawWorkerPath.replace(/\.asar([\\/])/, ".asar.unpacked$1")
    : rawWorkerPath;
  if (fs.existsSync(workerPath)) {
    try {
      return await packInWorker(workerPath, title, text);
    } catch {
      return buildDocxBuffer(title, text);
    }
  }
  return buildDocxBuffer(title, text);
}
