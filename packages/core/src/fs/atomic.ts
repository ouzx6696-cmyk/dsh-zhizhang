import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { classify } from "../errors/classify.js";

const DEFAULT_FS_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DEFAULT_FS_RETRY_DELAYS_MS = [25, 50, 100, 200, 400];

function errCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = Reflect.get(err, "code");
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export interface RetryFsOptions {
  codes?: ReadonlySet<string>;
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

/** 针对 Windows 防病毒/索引器短暂占用的统一文件操作退避重试原语。 */
export async function retryFsOp<T>(op: () => Promise<T>, opts?: RetryFsOptions): Promise<T> {
  const codes = opts?.codes ?? DEFAULT_FS_RETRY_CODES;
  const delays = opts?.delaysMs ?? DEFAULT_FS_RETRY_DELAYS_MS;
  const wait = opts?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (err) {
      const code = errCode(err);
      const delay = delays[attempt];
      if (!code || !codes.has(code) || delay === undefined) {
        throw err;
      }
      await wait(delay);
    }
  }
}

async function renameWithRetry(src: string, dest: string): Promise<void> {
  await retryFsOp(() => fs.rename(src, dest));
}

export interface AtomicWriteOptions {
  onEinval?: (dir: string) => void;
  mode?: number;
  /** 默认 true；临时锁文件等非持久化元信息可设为 false 跳过 fsync 降低磁盘 IOPS。 */
  sync?: boolean;
}

export async function atomicWrite(
  file: string,
  data: string | Uint8Array,
  opts?: AtomicWriteOptions,
): Promise<void> {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fh: fs.FileHandle | undefined;
  try {
    await fs.mkdir(dir, { recursive: true });
    fh = await fs.open(tmp, "wx", opts?.mode);
    await fh.writeFile(data);
    if (opts?.sync !== false) await fh.sync();
    await fh.close();
    fh = undefined;
    if (opts?.mode !== undefined && process.platform !== "win32") {
      await fs.chmod(tmp, opts.mode).catch(() => undefined);
    }
    await renameWithRetry(tmp, file);
    if (opts?.sync !== false && process.platform !== "win32") {
      try {
        const dfd = await fs.open(dir, "r");
        try {
          await dfd.sync();
        } finally {
          await dfd.close();
        }
      } catch (err) {
        const code = errCode(err);
        if (
          code === "EINVAL" ||
          code === "ENOTSUP" ||
          code === "EPERM" ||
          code === "EBADF" ||
          code === "EISDIR" ||
          code === "EACCES" ||
          code === "EROFS"
        ) {
          opts?.onEinval?.(dir);
        } else {
          throw err;
        }
      }
    }
  } catch (err) {
    if (fh) await fh.close().catch(() => undefined);
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw classify(err);
  }
}
