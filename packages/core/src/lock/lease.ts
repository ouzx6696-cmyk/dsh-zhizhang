import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Clock } from "../clock.js";
import { AppError, isAppError } from "../errors/app-error.js";
import { atomicWrite } from "../fs/atomic.js";
import { readJson } from "../fs/read.js";
import { FORMAT_VERSION, formatTag, WORKSPACE_META_DIR } from "../paths.js";
import { int, obj, str } from "../schema/index.js";
import { isPidAlive, withWriteLock, WORKSPACE_LOCK_KIND, type ResourceKey } from "./write-lock.js";

export interface Lease {
  readonly root: string;
  readonly owner: string;
  currentOwner(): string | undefined;
  release(): Promise<void>;
}

const LeaseSchema = obj({
  format: formatTag,
  owner: str(),
  pid: int(),
  host: str(),
  acquiredAt: str(),
});

async function readLeaseSafe(file: string) {
  try {
    return await readJson(file, LeaseSchema);
  } catch (err) {
    if (isAppError(err) && err.code === "storage.format_unsupported") {
      return undefined;
    }
    throw err;
  }
}

export async function acquireLease(
  root: string,
  clock: Clock,
  expectedOwner?: string,
): Promise<Lease> {
  const dir = path.join(root, WORKSPACE_META_DIR);
  const file = path.join(dir, "lease.json");
  await fs.mkdir(dir, { recursive: true });
  const host = os.hostname();
  const owner = `${host}:${process.pid}:${randomUUID()}`;
  const resource: ResourceKey = { kind: WORKSPACE_LOCK_KIND, path: root };
  await withWriteLock(resource, clock, async () => {
    const prev = await readLeaseSafe(file);
    if (expectedOwner !== undefined && prev?.owner !== expectedOwner) {
      throw new AppError("storage.conflict", "占用者已变化，请刷新后再接管");
    }
    if (prev && expectedOwner === undefined && (prev.host !== host || isPidAlive(prev.pid))) {
      throw new AppError("storage.locked", "写作文件夹已被另一个织章实例打开", {
        readonly: true,
        owner: prev.owner,
      });
    }
    await atomicWrite(
      file,
      JSON.stringify(
        {
          format: FORMAT_VERSION,
          owner,
          pid: process.pid,
          host,
          acquiredAt: clock.iso(),
        },
        null,
        2,
      ),
    );
  });
  return {
    root,
    owner,
    currentOwner() {
      try {
        return LeaseSchema(JSON.parse(readFileSync(file, "utf8")), file).owner;
      } catch {
        return undefined;
      }
    },
    async release() {
      await withWriteLock(resource, clock, async () => {
        const current = await readLeaseSafe(file);
        if (current?.owner === owner) await fs.rm(file, { force: true });
      });
    },
  };
}
