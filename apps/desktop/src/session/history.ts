/**
 * PI Tree Session 落盘：<状态目录>/sessions/<目标哈希>/<对话 id>.json + current.json 指针。
 * 写入 zhizhang/4.0（FORMAT_VERSION）树状会话格式，树操作由 tree.ts 提供。
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { emptyAgentUsage, type AgentUsage } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, normalizePathKey, readTextIfExists, shortHash } from "@zhizhang/core/fs";
import { syncSessionsInDir, upsertSessionMeta } from "@zhizhang/core/index-db";
import { FORMAT_VERSION, isReadableFormat } from "@zhizhang/core/paths";
import { isRecord } from "@zhizhang/core/schema";
import type { ConversationItem, Target } from "../shared/views.js";
import { activeMessages } from "./tree.js";
import type {
  AgentMessage,
  AgentToolCall,
  ConversationBranchMeta,
  ConversationFile,
  JsonArgs,
} from "./types.js";

export {
  activeMessages,
  appendMessage,
  forkAtMessage,
  listBranches,
  replaceActiveBranchWithSummary,
  resolveActiveBranch,
  selectBranch,
  selectLeaf,
} from "./tree.js";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseToolCall(value: unknown): AgentToolCall | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string")
    return undefined;
  const args: JsonArgs = isRecord(value.args) ? value.args : {};
  return { id: value.id, name: value.name, args };
}

function parseMessage(value: unknown): AgentMessage | undefined {
  if (!isRecord(value) || typeof value.id !== "string") return undefined;
  const parentId =
    typeof value.parentId === "string" && value.parentId ? value.parentId : undefined;
  const base = { id: value.id, at: num(value.at), ...(parentId ? { parentId } : {}) };
  switch (value.role) {
    case "user":
      return { role: "user", ...base, text: text(value.text) };
    case "summary":
      return { role: "summary", ...base, text: text(value.text), replaced: num(value.replaced) };
    case "tool":
      return {
        role: "tool",
        ...base,
        callId: text(value.callId),
        name: text(value.name),
        text: text(value.text),
        isError: value.isError === true,
      };
    case "assistant": {
      const calls = Array.isArray(value.toolCalls) ? value.toolCalls.map(parseToolCall) : [];
      const origin = isRecord(value.origin)
        ? { connection: text(value.origin.connection), model: text(value.origin.model) }
        : undefined;
      const thinking =
        typeof value.thinking === "string" && value.thinking ? value.thinking : undefined;
      return {
        role: "assistant",
        ...base,
        text: text(value.text),
        ...(thinking ? { thinking } : {}),
        toolCalls: calls.filter((c): c is AgentToolCall => c !== undefined),
        ...(origin ? { origin } : {}),
        ...(value.raw !== undefined ? { raw: value.raw } : {}),
      };
    }
    default:
      return undefined;
  }
}

function parseUsage(value: unknown): AgentUsage {
  if (!isRecord(value)) return emptyAgentUsage();
  return {
    input: num(value.input),
    cachedInput: num(value.cachedInput),
    cacheWrite: num(value.cacheWrite),
    output: num(value.output),
    cost: typeof value.cost === "number" ? value.cost : value.cost === null ? null : 0,
  };
}

function parseBranches(value: unknown): ConversationBranchMeta[] {
  if (!Array.isArray(value)) return [];
  const out: ConversationBranchMeta[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.leafId !== "string") continue;
    out.push({
      id: item.id,
      label: text(item.label) || "主线",
      leafId: item.leafId,
      at: num(item.at),
      ...(typeof item.lastDeltaSnapshot === "string" && item.lastDeltaSnapshot
        ? { lastDeltaSnapshot: item.lastDeltaSnapshot }
        : {}),
    });
  }
  return out;
}

function parseConversation(raw: string, file: string): ConversationFile {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AppError("storage.format_unsupported", `对话记录无法解析：${file}`, { file });
  }
  if (
    !isRecord(data) ||
    !isReadableFormat(data.format) ||
    typeof data.id !== "string" ||
    !isRecord(data.target) ||
    !isRecord(data.nodes)
  ) {
    throw new AppError("storage.format_unsupported", `不支持的对话记录格式：${file}`, { file });
  }
  const mode = data.target.mode === "toutiao" ? "toutiao" : "fanqie";
  const nodes: Record<string, AgentMessage> = {};
  for (const [id, rawNode] of Object.entries(data.nodes)) {
    const parsed = parseMessage(rawNode);
    if (parsed) nodes[id] = parsed;
  }
  const activeBranchId =
    typeof data.activeBranchId === "string" && data.activeBranchId
      ? data.activeBranchId
      : undefined;
  const frozenSkillIndex =
    typeof data.frozenSkillIndex === "string" && data.frozenSkillIndex
      ? data.frozenSkillIndex
      : undefined;
  return {
    format: FORMAT_VERSION,
    id: data.id,
    target: { mode, path: text(data.target.path) },
    title: text(data.title),
    created: text(data.created),
    updated: text(data.updated),
    ...(frozenSkillIndex ? { frozenSkillIndex } : {}),
    frozenAnchor: text(data.frozenAnchor),
    lastDeltaSnapshot: text(data.lastDeltaSnapshot),
    activeLeafId: text(data.activeLeafId),
    ...(activeBranchId ? { activeBranchId } : {}),
    nodes,
    branches: parseBranches(data.branches),
    usage: parseUsage(data.usage),
  };
}

export interface ConversationStore {
  current(target: Target): Promise<ConversationFile>;
  open(target: Target, id: string): Promise<ConversationFile>;
  create(target: Target): Promise<ConversationFile>;
  select(target: Target, id: string): Promise<ConversationFile>;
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

  function fresh(target: Target): ConversationFile {
    const now = clock.iso();
    return {
      format: FORMAT_VERSION,
      id: `c${clock.now().toString(36)}${randomBytes(3).toString("hex")}`,
      target: { mode: target.mode, path: path.resolve(target.path) },
      title: "",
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
            if (body !== undefined) {
              return parseConversation(body, file);
            }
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
    async create(target) {
      const created = fresh(target);
      await writePointer(target, created.id);
      return created;
    },
    async select(target, id) {
      const conv = await open(target, id);
      await writePointer(target, conv.id);
      return conv;
    },
    async save(conversation) {
      const target: Target = conversation.target;
      const filePath = fileOf(target, conversation.id);
      await atomicWrite(filePath, JSON.stringify(conversation, null, 2));
      const st = await fs.stat(filePath).catch(() => undefined);
      if (st) {
        try {
          upsertSessionMeta(stateDbPath, {
            id: conversation.id,
            targetDir: dirOf(target),
            title: conversation.title,
            updated: conversation.updated,
            userMessages: countUsers(conversation),
            filePath,
            mtimeMs: st.mtimeMs,
            size: st.size,
          });
        } catch {
          // best-effort index write
        }
      }
    },
    async list(target) {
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
            const conv = parseConversation(raw, file);
            return {
              id: conv.id,
              targetDir: dir,
              title: conv.title,
              updated: conv.updated,
              userMessages: countUsers(conv),
              filePath: file,
              mtimeMs,
              size,
            };
          } catch {
            return undefined;
          }
        });
        return metas.map((meta) => ({
          id: meta.id,
          title: meta.title,
          updated: meta.updated,
          messages: meta.userMessages,
          current: meta.id === currentId,
        }));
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
            });
          } catch {
            // 跳过旧版或损坏文件
          }
        }
        return items.sort((a, b) => b.updated.localeCompare(a.updated));
      }
    },
  };
}
