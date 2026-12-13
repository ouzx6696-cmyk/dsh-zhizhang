import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "../errors/app-error.js";
import { classify } from "../errors/classify.js";
import type { LockService, ResourceKey } from "../lock/index.js";
import { retryFsOp } from "./atomic.js";
import { isEnoent } from "./read.js";

/**
 * 目录本身是排他保留，最后一次原子写入的清单才是可见性边界。
 * 失败时不删文件：只搬走本次独占创建、身份未变且清单尚未发布的目录。
 * 断电后未发布的目录、无法核实身份的目录都原地保留，禁止覆盖重试。
 */
export async function createResource<T>(
  lock: LockService,
  resource: ResourceKey,
  manifest: string,
  exists: AppError,
  initialize: () => Promise<T>,
): Promise<T> {
  const dir = resource.path;
  return lock.write(resource, async () => {
    try {
      await fs.mkdir(dir);
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EEXIST"
      ) {
        throw exists;
      }
      throw classify(error);
    }
    const owner = await fs.lstat(dir, { bigint: true }).catch((err) => {
      const failure = classify(err);
      throw new AppError(failure.code, failure.message, { ...failure.data, retainedAt: dir });
    });
    try {
      return await initialize();
    } catch (error) {
      const original = classify(error);
      let retainedAt = dir;
      try {
        const current = await fs.lstat(dir, { bigint: true });
        const published = await fs.lstat(path.join(dir, manifest)).catch((err) => {
          if (isEnoent(err)) return undefined;
          throw err;
        });
        if (
          !published &&
          current.isDirectory() &&
          current.dev === owner.dev &&
          current.ino === owner.ino
        ) {
          const recovery = path.join(path.dirname(dir), ".zhizhang-incomplete-" + randomUUID());
          await retryFsOp(() => fs.rename(dir, recovery));
          retainedAt = recovery;
        }
      } catch {
        // 无法确认身份或挪走时，保留现场；下次创建会由 mkdir 拒绝覆盖。
      }
      throw new AppError(original.code, original.message, { ...original.data, retainedAt });
    }
  });
}
