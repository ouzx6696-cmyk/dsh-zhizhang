import { randomUUID } from "node:crypto";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { sha256 } from "@zhizhang/core/fs";
import { commands } from "@zhizhang/fanqie";
import type { CommandInput } from "../../shared/contract/index.js";

type Preview = CommandInput<"fanqie.work.previewLegacy">;
type Import = CommandInput<"fanqie.work.importLegacy">;
interface Snapshot {
  path: string;
  bytes: Buffer;
  options: string;
  expires: number;
}
const pending = new Map<string, Snapshot>();
const ttl = 15 * 60_000;
function options(root: string, input: Preview | Import) {
  return JSON.stringify([
    root,
    input.sourcePath,
    input.sourceKind,
    input.onDuplicate,
    input.prefaceMode,
    input.stripNotes,
    input.allowEmpty,
  ]);
}
export async function previewUpload(root: string, input: Preview) {
  if (
    input.sourceKind !== "single_txt" ||
    !input.upload ||
    !/^[/\\]*[^/\\:]+\.(txt|md)$/i.test(input.sourcePath) ||
    path.basename(input.sourcePath) !== input.sourcePath
  )
    throw new AppError("input.invalid", "请选择单个 TXT 或 Markdown 文件");
  const bytes = Buffer.from(input.upload, "base64");
  if (!bytes.length || bytes.length > 16 * 1024 * 1024 || bytes.toString("base64") !== input.upload)
    throw new AppError("input.invalid", "上传内容无效或超过 16 MB");
  const sourcePath = path.join(root, input.sourcePath);
  const result = await commands.previewLegacyWork({ ...input, sourcePath, sourceBytes: bytes });
  const snapshotId = randomUUID();
  while (pending.size >= 4) {
    const oldest = pending.keys().next().value;
    if (!oldest) break;
    pending.delete(oldest);
  }
  pending.set(snapshotId, {
    path: sourcePath,
    bytes,
    options: options(root, input),
    expires: Date.now() + ttl,
  });
  setTimeout(() => pending.delete(snapshotId), ttl).unref();
  return { ...result, snapshotId, sourceHash: sha256(bytes) };
}
export function legacySnapshot(root: string, id: string, input: Import) {
  const snapshot = pending.get(id);
  if (!snapshot || snapshot.expires <= Date.now() || snapshot.options !== options(root, input))
    throw new AppError("storage.conflict", "预览已过期或选项已变化，请重新预览");
  pending.delete(id);
  return snapshot;
}
