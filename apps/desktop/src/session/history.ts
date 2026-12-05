/**
 * PI Tree Session 落盘：<状态目录>/sessions/<目标哈希>/<对话 id>.json + current.json 指针。
 * 写入 zhizhang/4.0（FORMAT_VERSION）树状会话格式，树操作由 tree.ts 提供，反序列化由 history-parse.ts 提供。
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { emptyAgentUsage } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, normalizePathKey, readTextIfExists, shortHash } from "@zhizhang/core/fs";
import { deleteSessionMeta, syncSessionsInDir, upsertSessionMeta } from "@zhizhang/core/index-db";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import type { ConversationItem, SessionNewOptions, Target } from "../shared/views.js";
import { parseConversation, parseKind, parseScopeRef, text } from "./history-parse.js";
import { activeMessages } from "./tree.js";
import type { ConversationFile } from "./types.js";

export {
  activeMessages,
  appendMessage,
  forkAtMessage,
  listBranches,
  replaceActiveBranchWithSummary,
  resolveActiveBranch,
  resolveBranchCompactionState,
  selectBranch,
  selectLeaf,
  setBranchCompactionState,
} from "./tree.js";

export interface ConversationStore {
  current(target: Target): Promise<ConversationFile>;
  open(target: Target, id: string): Promise<ConversationFile>;
  create(target: Target, options?: SessionNewOptions): Promise<ConversationFile>;
  select(target: Target, id: string): Promise<ConversationFile>;
  setCurrent(target: Target, id: string): Promise<void>;
  remove(target: Target, id: string): Promise<string | undefined>;
  save(conversation: ConversationFile): Promise<void>;
  list(target: Target): Promise<ConversationItem[]>;
}

export function createConversationStore(
  root: string,
  clock: Clock,
  stateDbPath: string = path.join(path.dirname(root), "state.sqlite"),
): ConversationStore {
  const dirOf = (target: Target) =>
    path.join(root, `${target.mode}-${shortHash(normalizePathKey(target.path))}`);
  const fileOf = (target: Target, id: string) => {
    if (!/^[\w-]+$/.test(id)) throw new AppError("input.invalid", `对话 id 无效：${id}`, { id });
    return path.join(dirOf(target), `${id}.json`);
  };
  const pointerOf = (target: Target) => path.join(dirOf(target), "current.json");

  function fresh(target: Target, options?: SessionNewOptions): ConversationFile {
    const now = clock.iso();
    return {
      format: FORMAT_VERSION,
      id: `c${clock.now().toString(36)}${randomBytes(3).toString("hex")}`,
      target: { mode: target.mode, path: path.resolve(target.path) },
      title: options?.title?.trim() ?? "",
      ...(options?.kind ? { kind: options.kind } : {}),
      ...(options?.scopeRef ? { scopeRef: options.scopeRef } : {}),
      ...(options?.handoffFrom ? { handoffFrom: options.handoffFrom } : {}),
      created: now,
      updated: now,
      frozenAnchor: "",
      lastDeltaSnapshot: "",
      activeLeafId: "",
      nodes: {},
      branches: [],
      usage: emptyAgentUsage(),
    };
  }

  async function writePointer(target: Target, id: string): Promise<void> {
    await atomicWrite(pointerOf(target), JSON.stringify({ format: FORMAT_VERSION, id }, null, 2));
  }

  async function open(target: Target, id: string): Promise<ConversationFile> {
    const file = fileOf(target, id);
    const raw = await readTextIfExists(file);
    if (raw === undefined) throw new AppError("input.not_found", `未找到对话：${id}`, { id });
    return parseConversation(raw, file);
  }

  const countUsers = (conv: ConversationFile) =>
    activeMessages(conv).filter((m) => m.role === "user").length;
  const toMeta = (conv: ConversationFile, filePath: string, mtimeMs: number, size: number) => ({
    id: conv.id,
    targetDir: dirOf(conv.target),
    title: conv.title,
    updated: conv.updated,
    userMessages: countUsers(conv),
    filePath,
    mtimeMs,
    size,
    ...(conv.kind ? { kind: conv.kind } : {}),
    ...(conv.scopeRef ? { scopeRef: JSON.stringify(conv.scopeRef) } : {}),
    ...(conv.archived ? { archived: true } : {}),
  });

  const save = async (conversation: ConversationFile): Promise<void> => {
    const filePath = fileOf(conversation.target, conversation.id);
    const { parseWarnings: _ignoredWarnings, ...persistable } = conversation;
    await atomicWrite(filePath, JSON.stringify(persistable, null, 2));
    delete conversation.parseWarnings;
    const st = await fs.stat(filePath).catch(() => undefined);
    if (st) {
      try {
        upsertSessionMeta(stateDbPath, toMeta(conversation, filePath, st.mtimeMs, st.size));
      } catch {
        // best-effort index write
      }
    }
  };

  const list = async (target: Target): Promise<ConversationItem[]> => {
    const dir = dirOf(target);
    const pointer = await readTextIfExists(pointerOf(target));
    let currentId: string;
    try {
      currentId = pointer ? text(JSON.parse(pointer).id) : "";
    } catch {
      currentId = "";
    }
    try {
      const metas = await syncSessionsInDir(stateDbPath, dir, async (file, mtimeMs, size) => {
        const raw = await readTextIfExists(file);
        if (raw === undefined) return undefined;
        try {
          return toMeta(parseConversation(raw, file), file, mtimeMs, size);
        } catch {
          return undefined;
        }
      });
      return metas.map((meta) => {
        const kind = parseKind(meta.kind);
        const scopeRef = parseScopeRef(meta.scopeRef);
        return {
          id: meta.id,
          title: meta.title,
          updated: meta.updated,
          messages: meta.userMessages,
          current: meta.id === currentId,
          ...(kind ? { kind } : {}),
          ...(scopeRef ? { scopeRef } : {}),
          ...(meta.archived ? { archived: true } : {}),
        };
      });
    } catch {
      const names = await fs.readdir(dir).catch(() => []);
      const items: ConversationItem[] = [];
      for (const name of names) {
        if (!name.endsWith(".json") || name === "current.json") continue;
        const file = path.join(dir, name);
        const raw = await readTextIfExists(file);
        if (raw === undefined) continue;
        try {
          const conv = parseConversation(raw, file);
          items.push({
            id: conv.id,
            title: conv.title,
            updated: conv.updated,
            messages: countUsers(conv),
            current: conv.id === currentId,
            ...(conv.kind ? { kind: conv.kind } : {}),
            ...(conv.scopeRef ? { scopeRef: conv.scopeRef } : {}),
            ...(conv.archived ? { archived: true } : {}),
          });
        } catch {
          // 跳过旧版或损坏文件
        }
      }
      return items.sort((a, b) => b.updated.localeCompare(a.updated));
    }
  };

  return {
    async current(target) {
      const raw = await readTextIfExists(pointerOf(target));
      if (raw !== undefined) {
        let id: unknown;
        try {
          id = JSON.parse(raw).id;
        } catch {
          id = undefined;
        }
        if (typeof id === "string") {
          try {
            const file = fileOf(target, id);
            const body = await readTextIfExists(file);
            if (body !== undefined) return parseConversation(body, file);
            return { ...fresh(target), id };
          } catch {
            // 损坏的 current.json id 或旧版会话直接新建 v4.0 会话
          }
        }
      }
      const created = fresh(target);
      await writePointer(target, created.id);
      return created;
    },
    open,
    async create(target, options) {
      const created = fresh(target, options);
      await writePointer(target, created.id);
      if (options && (created.title || created.kind || created.scopeRef || created.handoffFrom)) {
        await save(created);
      }
      return created;
    },
    async select(target, id) {
      const conv = await open(target, id);
      await writePointer(target, conv.id);
      return conv;
    },
    setCurrent: writePointer,
    async remove(target, id) {
      const filePath = fileOf(target, id);
      await fs.rm(filePath, { force: true });
      try {
        deleteSessionMeta(stateDbPath, dirOf(target), id);
      } catch {
        // best-effort index delete
      }
      const ptr = await readTextIfExists(pointerOf(target));
      let pointed = "";
      if (ptr) {
        try {
          pointed = text(JSON.parse(ptr).id);
        } catch {
          // 损坏的指针按需重建
        }
      }
      if (pointed && pointed !== id) return pointed;
      const remaining = await list(target);
      const next = remaining.find((c) => !c.archived) ?? remaining[0];
      if (next) {
        await writePointer(target, next.id);
        return next.id;
      }
      await fs.rm(pointerOf(target), { force: true });
      return undefined;
    },
    save,
    list,
  };
}
