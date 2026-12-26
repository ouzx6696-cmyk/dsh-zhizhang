/**
 * PI Tree Session 持久化（zhizhang/6.0 SQLite-first）：
 * 直接读写 <状态目录>/state.sqlite 的 conversations / conversation_pointers 表。
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { emptyAgentUsage, type ModeTarget } from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { normalizePathKey, shortHash } from "@zhizhang/core/fs";
import {
  deleteConversationRecord,
  getCurrentConversationId,
  listConversationMetas,
  readConversationPayload,
  saveConversationRecord,
  setCurrentConversationId,
  type StoredConversationRecord,
} from "@zhizhang/core/index-db";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import type { ConversationItem, SessionNewOptions } from "./contracts.js";
import { parseConversation, parseKind, parseScopeRef } from "./history-parse.js";

import type { AgentMessage, ConversationFile } from "./types.js";

export {
  activeMessages,
  appendMessage,
  forkAtMessage,
  listBranches,
  replaceActiveBranchWithSummary,
  resolveActiveBranch,
  resolveBranchCognitivePhase,
  resolveBranchCompactionState,
  resolveBranchRevisionRounds,
  selectBranch,
  selectLeaf,
  setBranchCognitivePhase,
  setBranchCompactionState,
  setBranchRevisionRounds,
  handoffVisibleMessages,
  visibleMessages,
} from "./tree.js";

export interface ConversationStore<TTarget extends ModeTarget = ModeTarget> {
  current(target: TTarget): Promise<ConversationFile>;
  open(target: TTarget, id: string): Promise<ConversationFile>;
  create(
    target: TTarget,
    options?: SessionNewOptions,
    initialize?: (draft: ConversationFile) => void,
  ): Promise<ConversationFile>;
  select(target: TTarget, id: string): Promise<ConversationFile>;
  setCurrent(target: TTarget, id: string): Promise<void>;
  remove(target: TTarget, id: string): Promise<string | undefined>;
  save(conversation: ConversationFile, makeCurrent?: boolean): Promise<void>;
  list(target: TTarget): Promise<ConversationItem[]>;
}

/** 仅保留活跃分支最近 2 条助手节点的 raw SDK 对象（供思维签名回放），裁剪历史节点冗余 raw。 */
function snapshotBranch(conv: ConversationFile) {
  let userMessages = 0;
  const keepRawIds = new Set<string>();
  let kept = 0;
  let curId: string | undefined = conv.activeLeafId || undefined;
  const visited = new Set<string>();
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const node: AgentMessage | undefined = conv.nodes[curId];
    if (!node) break;
    if (node.role === "user") userMessages++;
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
  return { nodes: out, userMessages };
}

export function createConversationStore<TTarget extends ModeTarget = ModeTarget>(
  root: string,
  clock: Clock,
  stateDbPath: string = path.basename(root) === "sessions"
    ? path.join(path.dirname(root), "state.sqlite")
    : path.join(root, "state.sqlite"),
  opts?: { isSupportedMode?(mode: string): boolean },
): ConversationStore<TTarget> {
  const targetKeyOf = (target: ModeTarget) =>
    `${target.mode}-${shortHash(normalizePathKey(target.path))}`;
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
      ...(options?.cognitivePhase ? { cognitivePhase: options.cognitivePhase } : {}),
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

  function toRecord(conv: ConversationFile, targetKeyOverride?: string): StoredConversationRecord {
    const targetKey = targetKeyOverride ?? targetKeyOf(conv.target);
    const { parseWarnings: _ignored, ...rest } = conv;
    const { nodes, userMessages } = snapshotBranch(conv);
    const persistable = {
      ...rest,
      format: FORMAT_VERSION,
      nodes,
    };
    return {
      id: conv.id,
      targetKey,
      title: conv.title,
      updated: conv.updated,
      userMessages,
      ...(conv.kind ? { kind: conv.kind } : {}),
      ...(conv.scopeRef ? { scopeRef: JSON.stringify(conv.scopeRef) } : {}),
      ...(conv.archived ? { archived: true } : {}),
      payload: JSON.stringify(persistable),
    };
  }

  const writePointer = async (target: TTarget, id: string): Promise<void> => {
    setCurrentConversationId(stateDbPath, targetKeyOf(target), assertId(id));
  };

  async function open(target: TTarget, id: string): Promise<ConversationFile> {
    assertId(id);
    const key = targetKeyOf(target);
    const raw = readConversationPayload(stateDbPath, key, id);
    if (raw === undefined) throw new AppError("input.not_found", `未找到对话：${id}`, { id });
    return parseConversation(raw, `${key}/${id}`, opts);
  }

  const save = async (conversation: ConversationFile, makeCurrent = false): Promise<void> => {
    assertId(conversation.id);
    saveConversationRecord(stateDbPath, toRecord(conversation), makeCurrent);
    delete conversation.parseWarnings;
  };

  const list = async (target: TTarget): Promise<ConversationItem[]> => {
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
    async create(target, options, initialize) {
      const created = fresh(target, options);
      initialize?.(created);
      if (
        initialize ||
        created.title ||
        created.kind ||
        created.scopeRef ||
        created.handoffFrom ||
        created.cognitivePhase
      ) {
        // 交接胶囊、来源与 current 指针在一个 SQLite 事务内完成，不暴露空壳。
        await save(created, true);
      } else {
        setCurrentConversationId(stateDbPath, targetKeyOf(target), created.id);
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
