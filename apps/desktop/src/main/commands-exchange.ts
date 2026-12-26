import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zip } from "fflate";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, normalizePathKey } from "@zhizhang/core/fs";
import { isValidResourceSegment } from "@zhizhang/core/text";
import { exchange } from "@zhizhang/fanqie";
import type { CommandInput } from "../shared/contract/index.js";
import {
  workDirName,
  type CommandGroup,
  type CommandHandler,
  type CommandCtx,
} from "./commands-shared.js";

type Upload = NonNullable<CommandInput<"fanqie.exchange.previewImport">["files"]>;
type Ticket = {
  root: string;
  source: string;
  options: exchange.SkillImportOptions;
  hash: string;
  expires: number;
  clean: () => Promise<void>;
};
const pending = new WeakMap<CommandCtx, Map<string, Ticket>>();
const ttl = 15 * 60_000;
function worksRoot(ctx: CommandCtx, root: string) {
  const resolved = ctx.inside(root);
  if (normalizePathKey(resolved) !== normalizePathKey(ctx.roots().fanqie))
    throw new AppError("input.invalid", "请选择当前番茄作品根目录");
  return resolved;
}
async function uploadFiles(dir: string, files: Upload) {
  const names = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const parts = file.path.split("/");
    const key = file.path.normalize("NFC").toLowerCase();
    if (
      parts.length > 16 ||
      parts.some((s) => !isValidResourceSegment(s) || s === "." || s === ".." || /[\\:]/.test(s)) ||
      names.has(key) ||
      !/\.(?:ya?ml|md|txt|json)$/i.test(key)
    )
      throw new AppError("input.invalid", "书库文件名无效、重复或类型不支持", { path: file.path });
    names.add(key);
    bytes += file.data.length;
    if (bytes > 22400000 || !/^[\w+/]*={0,2}$/.test(file.data) || file.data.includes("_"))
      throw new AppError("input.invalid", "上传内容过大或编码异常");
    const dest = path.join(dir, ...parts);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, Buffer.from(file.data, "base64"), { flag: "wx" });
  }
}
async function bundle(dir: string) {
  const entries: Record<string, Uint8Array> = Object.create(null);
  let size = 0;
  async function walk(root: string) {
    for (const e of await fs.readdir(root, { withFileTypes: true })) {
      const file = path.join(root, e.name);
      if (e.isDirectory()) await walk(file);
      else if (e.isFile()) {
        size += (await fs.stat(file)).size;
        if (size > 128 * 1024 * 1024)
          throw new AppError("input.invalid", "交换目录超过 Web 下载上限，请使用桌面端");
        entries[path.relative(dir, file).split(path.sep).join("/")] = await fs.readFile(file);
      } else throw new AppError("input.invalid", "导出目录中含非普通文件");
    }
  }
  await walk(dir);
  return new Promise<Uint8Array>((resolve, reject) =>
    zip(entries, { level: 3 }, (err, data) => (err ? reject(err) : resolve(data))),
  );
}
export const EXCHANGE_HANDLERS: { [K in CommandGroup<"fanqie.exchange">]: CommandHandler<K> } = {
  async "fanqie.exchange.previewImport"(input, ctx) {
    const root = worksRoot(ctx, input.root);
    const tickets = pending.get(ctx) ?? new Map<string, Ticket>();
    pending.set(ctx, tickets);
    if (tickets.size >= 8) throw new AppError("gate.denied", "待确认的导入过多，请等待旧预演过期");
    let tmp: string | undefined;
    const clean = async () => {
      if (tmp) await fs.rm(tmp, { force: true, recursive: true });
    };
    try {
      let source: string | null;
      let supplementDir: string | null = null;
      if (ctx.host?.kind === "electron") {
        source = await ctx.host.pickDirectory("选择含 book.yaml 的技能书库");
        if (!source) return null;
        if (input.supplement) {
          supplementDir = await ctx.host.pickDirectory("选择独立的织章补充包");
          if (!supplementDir) return null;
        }
      } else {
        if (!input.files?.length || (input.supplement && !input.extra?.length))
          throw new AppError("input.invalid", "请上传完整书库和所选补充包");
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-import-"));
        source = path.join(tmp, "book");
        await uploadFiles(source, input.files);
        if (input.supplement && input.extra) {
          supplementDir = path.join(tmp, "extra");
          await uploadFiles(supplementDir, input.extra);
        }
      }
      const options = {
        chapterStatus: input.chapterStatus,
        ...(supplementDir ? { supplementDir } : {}),
      };
      const report = await exchange.previewSkillLibrary(source, options);
      const ticket = randomUUID();
      if (report.blockingReasons.length) {
        await clean();
        return { ...report, ticket: "" };
      }
      tickets.set(ticket, {
        source,
        options,
        hash: report.fingerprint,
        expires: Date.now() + ttl,
        root,
        clean,
      });
      setTimeout(() => {
        if (tickets.delete(ticket)) void clean().catch(() => undefined);
      }, ttl).unref();
      return { ...report, ticket };
    } catch (error) {
      await clean();
      throw error;
    }
  },
  async "fanqie.exchange.import"(input, ctx) {
    const tickets = pending.get(ctx);
    const t = tickets?.get(input.ticket);
    if (
      !t ||
      t.root !== worksRoot(ctx, input.root) ||
      t.hash !== input.fingerprint ||
      Date.now() >= t.expires
    )
      throw new AppError("storage.conflict", "导入预演已失效，请重新选择书库");
    tickets?.delete(input.ticket);
    try {
      return await exchange.importSkillLibrary(
        t.source,
        ctx.inside(path.join(t.root, workDirName(input.name))),
        t.hash,
        { ...t.options, workTitle: input.name },
      );
    } finally {
      await t.clean();
    }
  },
  async "fanqie.exchange.previewExport"({ work, ...options }, ctx) {
    return exchange.previewSkillExport(ctx.inside(work), options);
  },
  async "fanqie.exchange.export"({ work, fingerprint, ...options }, ctx) {
    const source = ctx.inside(work);
    const host = ctx.host;
    if (!host) throw new AppError("input.invalid", "没有可用的导出位置");
    const web = host.kind === "web";
    const parent = web
      ? await fs.mkdtemp(path.join(os.tmpdir(), "zhizhang-export-"))
      : await host.pickDirectory("选择保存新书库的上级目录");
    if (!parent) return null;
    try {
      const result = await exchange.exportSkillLibrary(
        source,
        path.join(parent, workDirName(path.basename(source)) + "-技能书库"),
        fingerprint,
        options,
      );
      if (!web) return result;
      if (!result.verified) throw new AppError("storage.conflict", "书库未通过读回核验");
      const out = await host.pickSave("fanqie", "zip");
      if (!out) return null;
      await atomicWrite(out, await bundle(parent));
      return {
        ...result,
        targetDir: undefined,
        supplementDir: undefined,
        downloadUrl: `/api/exports/${encodeURIComponent(path.basename(out))}`,
      };
    } finally {
      if (web) await fs.rm(parent, { recursive: true, force: true });
    }
  },
};
