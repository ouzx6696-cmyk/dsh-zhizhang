/** 导出用的 Word 文档打包（生产态走独立 worker_threads，按需懒加载 docx 不拖慢启动、不阻塞主线程）。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError } from "@zhizhang/core/errors";
import { isRecord } from "@zhizhang/core/schema";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_TIMEOUT_MS = 60_000;

function packInWorker(workerPath: string, title: string, text: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(workerPath, { workerData: { title, text } });
    } catch (err) {
      reject(
        new AppError("storage.io", err instanceof Error ? err.message : "无法启动 DOCX 打包线程"),
      );
      return;
    }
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
        finish(() => resolve(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
      } else {
        const message =
          isRecord(msg) && typeof msg.message === "string" ? msg.message : "DOCX 打包失败";
        finish(() => reject(new AppError("storage.io", message)));
      }
    });
    worker.once("error", (err) => {
      const message = err instanceof Error ? err.message : "DOCX 打包工作线程异常";
      finish(() => reject(new AppError("storage.io", message)));
    });
    worker.once("exit", (code) => {
      finish(() =>
        reject(new AppError("storage.io", `DOCX 打包工作线程异常退出（${code}）`, { code })),
      );
    });
  });
}

function resolveDocxWorkerPath(): string | undefined {
  const candidates = [
    path.resolve(here, "../worker/docx-worker.js"),
    path.resolve(here, "../../worker/docx-worker.js"),
  ];
  for (const candidate of candidates) {
    const resolved = candidate.includes(".asar")
      ? candidate.replace(/\.asar([\\/])/, ".asar.unpacked$1")
      : candidate;
    if (fs.existsSync(resolved)) return resolved;
  }
  return undefined;
}

export async function wordDocument(title: string, text: string): Promise<Buffer> {
  const workerPath = resolveDocxWorkerPath();
  if (workerPath) {
    return packInWorker(workerPath, title, text);
  }
  // 仅在无 worker 产物的源码单测环境中按需懒加载主线程构建器
  const { buildDocxBuffer } = await import("./docx-build.js");
  return buildDocxBuffer(title, text);
}
