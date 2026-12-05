/**
 * Node.js 文件系统草稿后端：读写工作目录下的 `.zhizhang/drafts/<key>.json`。
 * 与浏览器端 `drafts.ts` 物理隔离，避免 `node:*` 模块进入 Web / Electron 渲染包。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { draftFilePath, parseStored, type DraftEntry, type DraftFileBackend } from "./drafts.js";

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

/** Node.js 文件系统后端。 */
export function createNodeDraftBackend(): DraftFileBackend {
  return {
    async readFile(filePath: string): Promise<string | null> {
      try {
        return await fs.readFile(filePath, "utf8");
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
    },
    async writeFile(filePath: string, content: string): Promise<void> {
      const dir = path.dirname(filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(tmp, content, "utf8");
        await fs.rename(tmp, filePath);
      } catch (error) {
        await fs.unlink(tmp).catch(() => undefined);
        throw error;
      }
    },
    async removeFile(filePath: string): Promise<void> {
      try {
        await fs.unlink(filePath);
      } catch (error) {
        if (!isErrno(error, "ENOENT")) throw error;
      }
    },
    async listFiles(dirPath: string): Promise<string[]> {
      try {
        return await fs.readdir(dirPath);
      } catch (error) {
        if (isErrno(error, "ENOENT")) return [];
        throw error;
      }
    },
  };
}

/** 从 `.zhizhang/drafts/` 读取草稿；内容损坏时自动清理并返回 null。 */
export async function readDraftFile(
  workDir: string,
  key: string,
  backend: DraftFileBackend = createNodeDraftBackend(),
): Promise<DraftEntry | null> {
  const filePath = draftFilePath(workDir, key);
  const raw = await backend.readFile(filePath);
  if (raw == null) return null;
  const draft = parseStored(raw);
  if (draft) return draft;
  await backend.removeFile(filePath);
  return null;
}

/** 将草稿写入 `.zhizhang/drafts/`，返回保存时间戳。 */
export async function writeDraftFile(
  workDir: string,
  key: string,
  text: string,
  baseRevision: string,
  backend: DraftFileBackend = createNodeDraftBackend(),
  now: () => number = Date.now,
): Promise<number> {
  const savedAt = now();
  const payload: DraftEntry = { text, savedAt, baseRevision };
  await backend.writeFile(draftFilePath(workDir, key), JSON.stringify(payload));
  return savedAt;
}

/** 删除 `.zhizhang/drafts/` 下指定草稿。 */
export async function clearDraftFile(
  workDir: string,
  key: string,
  backend: DraftFileBackend = createNodeDraftBackend(),
): Promise<void> {
  await backend.removeFile(draftFilePath(workDir, key));
}
