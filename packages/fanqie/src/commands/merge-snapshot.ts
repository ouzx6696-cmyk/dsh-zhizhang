import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent, resolveResourcePathAsync, sha256 } from "@zhizhang/core/fs";
import { HISTORY_SLOTS } from "./chapter-history.js";
import type { PendingMergeRecord } from "./merge-recovery.js";

function conflict(file: string) {
  return new AppError("storage.conflict", "备份不完整或文件已变化，请保留新稿并重新检查：" + file, {
    file,
  });
}
async function digest(file: string): Promise<string | null> {
  const stat = await fs.lstat(file).catch((err) => {
    if (isEnoent(err)) return null;
    throw err;
  });
  if (!stat) return null;
  if (stat.isFile()) return sha256(await fs.readFile(file));
  if (!stat.isDirectory()) throw conflict(path.basename(file));
  const rows = [];
  for (const name of (await fs.readdir(file)).sort()) {
    const hash = await digest(path.join(file, name));
    if (!hash) throw conflict(name);
    rows.push([name, hash]);
  }
  return sha256(JSON.stringify(rows));
}
export async function backupDigest(dir: string, prepared = false) {
  if (!(await digest(path.join(dir, "bible", "bible.json")))) throw conflict("bible.json");
  const hashes = [];
  for (const name of [
    "chapters",
    "plan",
    "bible",
    "candidates",
    ...(prepared ? ["next-candidates"] : []),
  ]) {
    const hash = await digest(path.join(dir, name));
    if (!hash) throw conflict(name);
    hashes.push(hash);
  }
  return sha256(JSON.stringify(hashes));
}
export async function verifyBackup(rec: PendingMergeRecord) {
  if (
    !rec.backupHash ||
    (await backupDigest(rec.backupDir, rec.preparedCandidates)) !== rec.backupHash
  )
    throw conflict("合章备份");
}
export async function checkMergeExtras(work: string, rec: PendingMergeRecord, nextHash: string) {
  const bible = await digest(path.join(work, "bible", "bible.json"));
  if (
    bible !== nextHash &&
    bible !== (await digest(path.join(rec.backupDir, "bible", "bible.json")))
  )
    throw conflict("bible.json");
  if (rec.completedSteps.includes("remap_candidates")) return;
  const moved = new Map(rec.renumbered.map((r) => [r.to, r.from]));
  for (const id of new Set([...rec.removedIds, ...moved.keys(), ...moved.values()])) {
    const current = await digest(await resolveResourcePathAsync(work, "candidates", id));
    if (!current) continue;
    const old = await digest(await resolveResourcePathAsync(rec.backupDir, "candidates", id));
    const from = moved.get(id);
    if (
      current !== old &&
      (!from ||
        current !==
          (await digest(
            await resolveResourcePathAsync(
              rec.backupDir,
              rec.preparedCandidates ? "next-candidates" : "candidates",
              rec.preparedCandidates ? id : from,
            ),
          )))
    )
      throw conflict("candidates/" + id);
  }
}
export async function prepareRollback(work: string, rec: PendingMergeRecord) {
  await verifyBackup(rec);
  if (!rec.intentId || !rec.targets?.length) throw conflict("pending.json");
  const targets = new Map(rec.targets.map((t) => [path.normalize(t.file), t.hash]));
  const changes: Array<{
    file: string;
    src: string;
    dst: string;
    before: string | null;
    original: string | null;
  }> = [];
  async function inspect(folder: string, name: string) {
    const file = path.join(folder, name);
    const dst = await resolveResourcePathAsync(work, folder, name);
    const src = await resolveResourcePathAsync(rec.backupDir, folder, name);
    const before = await digest(dst);
    const original = folder === ".journal" ? null : await digest(src);
    if (before === original) return;
    if (
      (folder === "chapters" || folder === "plan") &&
      before !== targets.get(file) &&
      !(before === null && rec.obsoleteIds.includes(path.basename(name, ".md")))
    )
      throw conflict(file);
    return { file, src, dst, before, original };
  }
  const entries = [[".journal", rec.intentId + ".json"]];
  for (const id of new Set([...rec.backedUpIds, ...rec.writtenIds])) {
    entries.push(["chapters", id + ".md"], ["candidates", id]);
  }
  for (const folder of ["plan", "bible"]) {
    for (const name of (await fs.readdir(path.join(rec.backupDir, folder))).sort()) {
      if (name.endsWith(".json")) entries.push([folder, name]);
    }
  }
  if (
    targets.has(path.join("plan", HISTORY_SLOTS)) &&
    !entries.some(([folder, name]) => folder === "plan" && name === HISTORY_SLOTS)
  )
    entries.push(["plan", HISTORY_SLOTS]);
  for (const [folder, name] of entries) {
    const entry = await inspect(folder, name);
    if (entry) changes.push(entry);
  }
  const revision = sha256(JSON.stringify([rec, changes]));
  const preview = { revision, files: changes.map((c) => c.file) };
  return {
    preview,
    async restore(mark: () => Promise<void>) {
      const snapshot = await fs.mkdtemp(path.join(work, "history", "before-rollback-"));
      for (const c of changes) {
        if (!c.before) continue;
        const saved = path.join(snapshot, c.file);
        await fs.mkdir(path.dirname(saved), { recursive: true });
        await fs.cp(c.dst, saved, { recursive: true, force: false, errorOnExist: true });
        if ((await digest(saved)) !== c.before) throw conflict(c.file);
      }
      await verifyBackup(rec);
      await mark();
      for (const c of changes) {
        if ((await digest(c.dst)) !== c.before) throw conflict(c.file);
        if (c.original && (await digest(c.src)) !== c.original) throw conflict(c.file);
        if (!c.original || c.file.startsWith("candidates" + path.sep)) {
          await fs.rm(c.dst, { recursive: true, force: true });
        }
        if (c.original) {
          await fs.mkdir(path.dirname(c.dst), { recursive: true });
          if (c.file.startsWith("candidates" + path.sep))
            await fs.cp(c.src, c.dst, { recursive: true, force: false, errorOnExist: true });
          else await atomicWrite(c.dst, await fs.readFile(c.src, "utf8"));
        }
        if ((await digest(c.dst)) !== c.original) throw conflict(c.file);
      }
    },
  };
}
