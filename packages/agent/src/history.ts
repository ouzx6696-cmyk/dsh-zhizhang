/**
 * PI Tree Session 持久化（zhizhang/5.0 SQLite-first）：
 * - 直接读写 <状态目录>/state.sqlite 的 conversations / conversation_pointers 表（零目录扫描、零临时文件 fsync）；
 * - 首次访问旧 target 时自动从历史 <状态目录>/sessions/<targetHash>/*.json + current.json 无损迁入 SQLite。
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { emptyAgentUsage, type ModeTarget } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent, normalizePathKey, readTextIfExists, shortHash } from "@zhizhang/core/fs";
import {
  deleteConversationRecord,
  getCurrentConversationId,
  hasStateMigration,
  importLegacyConversationsBatch,
  listConversationMetas,
  readConversationPayload,
  saveConversationRecord,
  setCurrentConversationId,
  type StoredConversationRecord,
} from "@zhizhang/core/index-db";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import type { ConversationItem, SessionNewOptions } from "./contracts.js";
import { parseConversation, parseKind, parseScopeRef, text } from "./history-parse.js";
import { activeMessages } from "./tree.js";
import type { AgentMessage, ConversationFile } from "./types.js";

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

export interface ConversationStore<TTarget extends ModeTarget = ModeTarget> {
  current(target: TTarget): Promise<ConversationFile>;
  open(target: TTarget, id: string): Promise<ConversationFile>;
  create(target: TTarget, options?: SessionNewOptions): Promise<ConversationFile>;
  select(target: TTarget, id: string): Promise<ConversationFile>;
  setCurrent(target: TTarget, id: string): Promise<void>;
  remove(target: TTarget, id: string): Promise<string | undefined>;
  save(conversation: ConversationFile): Promise<void>;
  list(target: TTarget): Promise<ConversationItem[]>;
}

/** 仅保留活跃分支最近 2 条助手节点的 raw SDK 对象（供思维签名回放），裁剪历史节点冗余 raw。 */
function stripStaleRawBlobs(conv: ConversationFile): Record<string, AgentMessage> {
  const keepRawIds = new Set<string>();
  let kept = 0;
  let curId: string | undefined = conv.activeLeafId || undefined;
  const visited = new Set<string>();
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const node: AgentMessage | undefined = conv.nodes[curId];
    if (!node) break;
    if (node.role === "assistant" && node.raw !== undefined && kept < 2) {
      keepRawIds.add(curId);
      kept += 1;
    }
    curId = node.parentId;
  }
  const out: Record<string, AgentMessage> = {};
  for (const [id, node] of Object.entries(conv.nodes)) {
    if (node.role === "assistant" && node.raw !== undefined && !keepRawIds.has(id)) {
      const { raw: _drop, ...cleanMsg } = node;
      out[id] = cleanMsg;
    } else {
      out[id] = node;
    }
  }
  return out;
}

export function createConversationStore<TTarget extends ModeTarget = ModeTarget>(
  root: string,
  clock: Clock,
  stateDbPath: string = path.basename(root) === "sessions"
    ? path.join(path.dirname(root), "state.sqlite")
    : path.join(root, "state.sqlite"),
  opts?: { isSupportedMode?(mode: string): boolean },
): ConversationStore<TTarget> {
  const migratedTargets = new Set<string>();
  const migrationInFlight = new Map<string, Promise<void>>();

  const targetKeyOf = (target: ModeTarget) =>
    `${target.mode}-${shortHash(normalizePathKey(target.path))}`;
  const legacyDirOf = (target: ModeTarget) => path.join(root, targetKeyOf(target));
  const assertId = (id: string) => {
    if (!/^[\w-]+$/.test(id)) throw new AppError("input.invalid", `对话 id 无效：${id}`, { id });
    return id;
  };

  function fresh(target: TTarget, options?: SessionNewOptions): ConversationFile {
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

  const countUsers = (conv: ConversationFile) =>
    activeMessages(conv).filter((m) => m.role === "user").length;

  function toRecord(conv: ConversationFile, targetKeyOverride?: string): StoredConversationRecord {
    const targetKey = targetKeyOverride ?? targetKeyOf(conv.target);
    const { parseWarnings: _ignored, ...rest } = conv;
    const persistable = {
      ...rest,
      format: FORMAT_VERSION,
      nodes: stripStaleRawBlobs(conv),
    };
    return {
      id: conv.id,
      targetKey,
      title: conv.title,
      updated: conv.updated,
      userMessages: countUsers(conv),
      ...(conv.kind ? { kind: conv.kind } : {}),
      ...(conv.scopeRef ? { scopeRef: JSON.stringify(conv.scopeRef) } : {}),
      ...(conv.archived ? { archived: true } : {}),
      payload: JSON.stringify(persistable),
    };
  }

  /** 若存在旧版 sessions/<targetKey>/*.json，首次访问时按 targetKey 单飞且一次性事务迁入 state.sqlite。 */
  const ensureMigrated = async (target: ModeTarget): Promise<void> => {
    const targetKey = targetKeyOf(target);
    if (migratedTargets.has(targetKey)) return;
    const inflight = migrationInFlight.get(targetKey);
    if (inflight) return inflight;

    const task = (async () => {
      const migrationKey = `sessions:${targetKey}`;
      if (hasStateMigration(stateDbPath, migrationKey)) {
        migratedTargets.add(targetKey);
        return;
      }
      const dir = legacyDirOf(target);
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch (err) {
        if (isEnoent(err)) {
          migratedTargets.add(targetKey);
          return;
        }
        throw err;
      }
      const jsonNames = names.filter((n) => n.endsWith(".json") && n !== "current.json");
      const ptrRaw = await readTextIfExists(path.join(dir, "current.json"));
      let currentId = "";
      if (ptrRaw) {
        try {
          const parsedId = text(JSON.parse(ptrRaw).id);
          if (parsedId) currentId = assertId(parsedId);
        } catch {
          currentId = "";
        }
      }
      if (jsonNames.length === 0 && !currentId) {
        migratedTargets.add(targetKey);
        return;
      }
      const records: StoredConversationRecord[] = [];
      for (const name of jsonNames) {
        const file = path.join(dir, name);
        const raw = await readTextIfExists(file);
        if (raw === undefined) continue;
        try {
          const conv = parseConversation(raw, file, opts);
          assertId(conv.id);
          records.push(toRecord(conv, targetKey));
        } catch {
          // 跳过损坏或非法 ID 的旧文件，不阻塞其余会话迁移
        }
      }
      importLegacyConversationsBatch(
        stateDbPath,
        migrationKey,
        clock.iso(),
        records,
        currentId ? { targetKey, currentId } : undefined,
      );
      migratedTargets.add(targetKey);
    })().finally(() => {
      migrationInFlight.delete(targetKey);
    });

    migrationInFlight.set(targetKey, task);
    return task;
  };

  const writePointer = async (target: TTarget, id: string): Promise<void> => {
    await ensureMigrated(target);
    setCurrentConversationId(stateDbPath, targetKeyOf(target), assertId(id));
  };

  async function open(target: TTarget, id: string): Promise<ConversationFile> {
    assertId(id);
    await ensureMigrated(target);
    const key = targetKeyOf(target);
    const raw = readConversationPayload(stateDbPath, key, id);
    if (raw === undefined) throw new AppError("input.not_found", `未找到对话：${id}`, { id });
    return parseConversation(raw, `${key}/${id}`, opts);
  }

  const save = async (conversation: ConversationFile): Promise<void> => {
    await ensureMigrated(conversation.target);
    assertId(conversation.id);
    saveConversationRecord(stateDbPath, toRecord(conversation));
    delete conversation.parseWarnings;
  };

  const list = async (target: TTarget): Promise<ConversationItem[]> => {
    await ensureMigrated(target);
    const key = targetKeyOf(target);
    const currentId = getCurrentConversationId(stateDbPath, key) ?? "";
    return listConversationMetas(stateDbPath, key).map((meta) => {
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
  };

  return {
    async current(target) {
      await ensureMigrated(target);
      const key = targetKeyOf(target);
      const id = getCurrentConversationId(stateDbPath, key);
      if (id) {
        try {
          const raw = readConversationPayload(stateDbPath, key, assertId(id));
          if (raw !== undefined) return parseConversation(raw, `${key}/${id}`, opts);
          return { ...fresh(target), id };
        } catch {
          // 损坏的指针或会话直接创建新会话
        }
      }
      const created = fresh(target);
      setCurrentConversationId(stateDbPath, key, created.id);
      return created;
    },
    open,
    async create(target, options) {
      await ensureMigrated(target);
      const created = fresh(target, options);
      setCurrentConversationId(stateDbPath, targetKeyOf(target), created.id);
      if (options && (created.title || created.kind || created.scopeRef || created.handoffFrom)) {
        await save(created);
      }
      return created;
    },
    async select(target, id) {
      const conv = await open(target, id);
      setCurrentConversationId(stateDbPath, targetKeyOf(target), conv.id);
      return conv;
    },
    setCurrent: writePointer,
    async remove(target, id) {
      assertId(id);
      await ensureMigrated(target);
      const key = targetKeyOf(target);
      deleteConversationRecord(stateDbPath, key, id);
      const pointed = getCurrentConversationId(stateDbPath, key) ?? "";
      if (pointed && pointed !== id) return pointed;
      const remaining = await list(target);
      const next = remaining.find((c) => !c.archived) ?? remaining[0];
      if (next) {
        setCurrentConversationId(stateDbPath, key, next.id);
        return next.id;
      }
      setCurrentConversationId(stateDbPath, key, "");
      return undefined;
    },
    save,
    list,
  };
}
