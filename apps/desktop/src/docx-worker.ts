import { parentPort, workerData } from "node:worker_threads";
import { isRecord } from "@zhizhang/core/schema";
import { buildDocxBuffer } from "./docx-build.js";

async function run(): Promise<void> {
  if (
    !isRecord(workerData) ||
    typeof workerData.title !== "string" ||
    typeof workerData.text !== "string"
  ) {
    parentPort?.postMessage({ ok: false, message: "DOCX worker 缺少导出参数" });
    return;
  }
  const bytes = await buildDocxBuffer(workerData.title, workerData.text);
  parentPort?.postMessage({ ok: true, bytes });
}

run().catch((err: unknown) => {
  parentPort?.postMessage({
    ok: false,
    message: err instanceof Error ? err.message : String(err),
  });
});
