import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError, classify } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import { WORKSPACE_META_DIR } from "@zhizhang/core/paths";
import { lit, num, obj, str, type Infer } from "@zhizhang/core/schema";
import { commands } from "@zhizhang/fanqie";
import type { CommandInput } from "../../shared/contract/index.js";

type Preview = CommandInput<"fanqie.work.previewLegacy">;
type Import = CommandInput<"fanqie.work.importLegacy">;

const TTL_MS = 15 * 60_000;
const MAX_STAGING = 8;
const SNAPSHOT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FOLDER_TEXT_EXT_RE = /\.(txt|md)$/i;

const SnapshotMetaSchema = obj({
  id: str({ min: 1 }),
  kind: lit("upload", "local"),
  sourcePath: str({ min: 1 }),
  sourceKind: lit("single_txt", "folder"),
  sourceHash: str({ min: 64, max: 64 }),
  options: str({ min: 1 }),
  createdAt: num({ min: 0 }),
  expiresAt: num({ min: 0 }),
});
type SnapshotMeta = Infer<typeof SnapshotMetaSchema>;

export interface ResolvedLegacySnapshot {
  path: string;
  bytes?: Buffer;
  sourceHash: string;
}

function stagingDirOf(root: string): string {
  return path.join(root, WORKSPACE_META_DIR, "import-staging");
}

function optionsKey(root: string, input: Preview | Import, resolvedSourcePath: string): string {
  return JSON.stringify([
    path.resolve(root),
    path.resolve(resolvedSourcePath),
    input.sourceKind,
    input.onDuplicate ?? "",
    input.prefaceMode ?? "",
    input.stripNotes ?? false,
    input.allowEmpty ?? false,
  ]);
}

async function computeLocalSourceHash(
  sourcePath: string,
  sourceKind: "single_txt" | "folder",
): Promise<string> {
  if (sourceKind === "single_txt") {
    try {
      const bytes = await fs.readFile(sourcePath);
      return sha256(bytes);
    } catch (err) {
      throw classify(err);
    }
  }
  const entries = await fs.readdir(sourcePath, { withFileTypes: true }).catch((err) => {
    throw classify(err);
  });
  const files = entries
    .filter((entry) => entry.isFile() && FOLDER_TEXT_EXT_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const digests: Array<[string, string]> = [];
  for (const name of files) {
    const bytes = await fs.readFile(path.join(sourcePath, name)).catch((err) => {
      throw classify(err);
    });
    digests.push([name, sha256(bytes)]);
  }
  return sha256(JSON.stringify(digests));
}

async function removeSnapshotFiles(stagingDir: string, id: string): Promise<void> {
  await Promise.all([
    fs.rm(path.join(stagingDir, `${id}.json`), { force: true }).catch(() => undefined),
    fs.rm(path.join(stagingDir, `${id}.bin`), { force: true }).catch(() => undefined),
  ]);
}

/** 清理过期或超出配额的历史暂存快照，防止磁盘累积。 */
export async function pruneImportStaging(root: string, now = Date.now()): Promise<void> {
  const stagingDir = stagingDirOf(root);
  const files = await fs.readdir(stagingDir).catch((err) => {
    if (isEnoent(err)) return [];
    return [];
  });
  const live: Array<{ id: string; createdAt: number }> = [];
  const referencedIds = new Set<string>();
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    if (!SNAPSHOT_ID_RE.test(id)) {
      await fs.rm(path.join(stagingDir, file), { force: true }).catch(() => undefined);
      continue;
    }
    const raw = await readTextIfExists(path.join(stagingDir, file));
    if (raw === undefined) continue;
    try {
      const meta = SnapshotMetaSchema(JSON.parse(raw), "importSnapshot");
      if (meta.expiresAt <= now) {
        await removeSnapshotFiles(stagingDir, id);
      } else {
        live.push({ id, createdAt: meta.createdAt });
        referencedIds.add(id);
      }
    } catch {
      await removeSnapshotFiles(stagingDir, id);
    }
  }
  // 清理孤立的 .bin 文件
  for (const file of files) {
    if (!file.endsWith(".bin")) continue;
    const id = file.slice(0, -4);
    if (!referencedIds.has(id)) {
      await fs.rm(path.join(stagingDir, file), { force: true }).catch(() => undefined);
    }
  }
  if (live.length >= MAX_STAGING) {
    live.sort((a, b) => a.createdAt - b.createdAt);
    const excess = live.length - (MAX_STAGING - 1);
    for (const item of live.slice(0, excess)) {
      await removeSnapshotFiles(stagingDir, item.id);
    }
  }
}

async function writeSnapshot(
  root: string,
  meta: SnapshotMeta,
  uploadBytes?: Buffer,
): Promise<void> {
  const stagingDir = stagingDirOf(root);
  await fs.mkdir(stagingDir, { recursive: true });
  await pruneImportStaging(root, meta.createdAt);
  if (uploadBytes !== undefined) {
    const tmpBin = path.join(stagingDir, `.${meta.id}.${process.pid}.tmp`);
    const binPath = path.join(stagingDir, `${meta.id}.bin`);
    await fs.writeFile(tmpBin, uploadBytes, { mode: 0o600 });
    await fs.rename(tmpBin, binPath);
  }
  await atomicWrite(path.join(stagingDir, `${meta.id}.json`), JSON.stringify(meta, null, 2), {
    mode: 0o600,
  });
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
  const sourceHash = sha256(bytes);
  const now = Date.now();
  await writeSnapshot(
    root,
    {
      id: snapshotId,
      kind: "upload",
      sourcePath,
      sourceKind: "single_txt",
      sourceHash,
      options: optionsKey(root, input, sourcePath),
      createdAt: now,
      expiresAt: now + TTL_MS,
    },
    bytes,
  );
  return { ...result, snapshotId, sourceHash };
}

export async function previewLocalSource(root: string, sourcePath: string, input: Preview) {
  const result = await commands.previewLegacyWork({
    sourcePath,
    sourceKind: input.sourceKind,
    ...(input.onDuplicate ? { onDuplicate: input.onDuplicate } : {}),
    ...(input.prefaceMode ? { prefaceMode: input.prefaceMode } : {}),
    ...(input.stripNotes !== undefined ? { stripNotes: input.stripNotes } : {}),
    ...(input.allowEmpty !== undefined ? { allowEmpty: input.allowEmpty } : {}),
  });
  const sourceHash = await computeLocalSourceHash(sourcePath, input.sourceKind);
  const snapshotId = randomUUID();
  const now = Date.now();
  try {
    await writeSnapshot(root, {
      id: snapshotId,
      kind: "local",
      sourcePath,
      sourceKind: input.sourceKind,
      sourceHash,
      options: optionsKey(root, input, sourcePath),
      createdAt: now,
      expiresAt: now + TTL_MS,
    });
    return { ...result, snapshotId, sourceHash };
  } catch {
    // 只读工作区预览时回退无暂存返回，确保只读诊断不受影响
    return { ...result, sourceHash };
  }
}

export async function legacySnapshot(
  root: string,
  id: string,
  input: Import,
  resolvedLocalSourcePath?: string,
): Promise<ResolvedLegacySnapshot> {
  if (!SNAPSHOT_ID_RE.test(id)) {
    throw new AppError("storage.conflict", "预览标识无效，请重新预览");
  }
  const stagingDir = stagingDirOf(root);
  const metaPath = path.join(stagingDir, `${id}.json`);
  const raw = await readTextIfExists(metaPath);
  if (raw === undefined) {
    throw new AppError("storage.conflict", "预览已过期或不存在，请重新预览");
  }
  let meta: SnapshotMeta;
  try {
    meta = SnapshotMetaSchema(JSON.parse(raw), "importSnapshot");
  } catch {
    await removeSnapshotFiles(stagingDir, id);
    throw new AppError("storage.conflict", "预览暂存已损坏，请重新预览");
  }
  const now = Date.now();
  const expectedPath =
    meta.kind === "upload"
      ? path.join(root, input.sourcePath)
      : (resolvedLocalSourcePath ?? path.resolve(input.sourcePath));
  if (
    meta.expiresAt <= now ||
    meta.sourceKind !== input.sourceKind ||
    meta.options !== optionsKey(root, input, expectedPath)
  ) {
    if (meta.expiresAt <= now) await removeSnapshotFiles(stagingDir, id);
    throw new AppError("storage.conflict", "预览已过期或选项已变化，请重新预览");
  }

  if (meta.kind === "upload") {
    const binPath = path.join(stagingDir, `${id}.bin`);
    const bytes = await fs.readFile(binPath).catch(() => undefined);
    await removeSnapshotFiles(stagingDir, id);
    if (!bytes || sha256(bytes) !== meta.sourceHash) {
      throw new AppError("storage.conflict", "上传暂存文件已缺失或被篡改，请重新预览");
    }
    return { path: meta.sourcePath, bytes, sourceHash: meta.sourceHash };
  }

  const currentHash = await computeLocalSourceHash(meta.sourcePath, meta.sourceKind).catch(
    () => "",
  );
  await removeSnapshotFiles(stagingDir, id);
  if (!currentHash || currentHash !== meta.sourceHash) {
    throw new AppError("storage.conflict", "源文件自预览后已变化，请重新预览");
  }
  return { path: meta.sourcePath, sourceHash: meta.sourceHash };
}
