/** 导出用的 Word 文档打包（优先走 worker_threads，不阻塞 Electron 主线程事件循环）。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";
import { buildDocxBuffer } from "./docx-build.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function packInWorker(workerPath: string, title: string, text: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { title, text } });
    let settled = false;
    worker.once("message", (msg: unknown) => {
      if (settled) return;
      settled = true;
      if (isRecord(msg) && msg.ok === true && msg.bytes instanceof Uint8Array) {
        resolve(Buffer.from(msg.bytes));
      } else {
        const message =
          isRecord(msg) && typeof msg.message === "string" ? msg.message : "DOCX 打包失败";
        reject(new AppError("storage.io", message));
      }
    });
    worker.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(new AppError("storage.io", err.message));
    });
    worker.once("exit", (code) => {
      if (settled) return;
      settled = true;
      reject(new AppError("storage.io", `DOCX 打包工作线程异常退出（${code}）`, { code }));
    });
  });
}

export async function wordDocument(title: string, text: string): Promise<Buffer> {
  const workerPath = path.join(here, "docx-worker.js");
  // Node worker_threads 无法直接从 app.asar 虚拟路径加载 ESM/chunk，打包态与 worker 异常统一回退主线程打包。
  if (!workerPath.includes(".asar") && fs.existsSync(workerPath)) {
    try {
      return await packInWorker(workerPath, title, text);
    } catch {
      return buildDocxBuffer(title, text);
    }
  }
  return buildDocxBuffer(title, text);
}
