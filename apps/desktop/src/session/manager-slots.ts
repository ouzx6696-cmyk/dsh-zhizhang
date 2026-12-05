/**
 * SessionManager 运行槽缓存与并发加载去重：
 * - 按 sKey 合并并发显式打开（loadingSlots）；
 * - 按 tKey 合并冷启动 current(target) 并发加载（loadingCurrent），避免重复创建初始会话。
 */
import type { Target } from "../shared/views.js";
import type { SessionDeps, TargetState } from "./turn-runner.js";
import type { ConversationFile } from "./types.js";

const MAX_CACHED_SLOTS = 32;

export interface SlotRegistry {
  createSlot(target: Target, conversation: ConversationFile): TargetState;
  resolveSlot(target: Target, explicitId?: string): Promise<TargetState>;
}

export function createSlotRegistry(
  deps: SessionDeps,
  states: Map<string, TargetState>,
  activeByTarget: Map<string, string>,
  keyOf: (target: Target) => string,
  slotKeyOf: (target: Target, conversationId: string) => string,
): SlotRegistry {
  const loadingSlots = new Map<string, Promise<TargetState>>();
  const loadingCurrent = new Map<string, Promise<TargetState>>();

  function evictIdleSlots(): void {
    if (states.size <= MAX_CACHED_SLOTS) return;
    for (const [k, s] of states) {
      if (states.size <= MAX_CACHED_SLOTS) break;
      if (!s.busy && activeByTarget.get(keyOf(s.target)) !== s.conversation.id) states.delete(k);
    }
  }

  function createSlot(target: Target, conversation: ConversationFile): TargetState {
    const sKey = slotKeyOf(target, conversation.id);
    const existing = states.get(sKey);
    if (existing) return existing;
    const slot: TargetState = {
      target,
      conversation,
      busy: false,
      stream: "",
      thinkingStream: "",
      since: deps.clock.iso(),
      activeSubagents: new Map(),
      steeringQueue: [],
    };
    states.set(sKey, slot);
    evictIdleSlots();
    return slot;
  }

  function openSlot(target: Target, id: string): Promise<TargetState> {
    const sKey = slotKeyOf(target, id);
    const hit = states.get(sKey);
    if (hit) {
      states.delete(sKey);
      states.set(sKey, hit);
      return Promise.resolve(hit);
    }
    let pending = loadingSlots.get(sKey);
    if (!pending) {
      pending = deps.store
        .open(target, id)
        .then((conversation) => states.get(sKey) ?? createSlot(target, conversation))
        .finally(() => {
          if (loadingSlots.get(sKey) === pending) loadingSlots.delete(sKey);
        });
      loadingSlots.set(sKey, pending);
    }
    return pending;
  }

  function loadCurrentSlot(target: Target): Promise<TargetState> {
    const tKey = keyOf(target);
    let pending = loadingCurrent.get(tKey);
    if (!pending) {
      pending = deps.store
        .current(target)
        .then((conv) => {
          if (!activeByTarget.has(tKey)) activeByTarget.set(tKey, conv.id);
          return states.get(slotKeyOf(target, conv.id)) ?? createSlot(target, conv);
        })
        .finally(() => {
          if (loadingCurrent.get(tKey) === pending) loadingCurrent.delete(tKey);
        });
      loadingCurrent.set(tKey, pending);
    }
    return pending;
  }

  async function resolveSlot(target: Target, explicitId?: string): Promise<TargetState> {
    const tKey = keyOf(target);
    const id = explicitId || activeByTarget.get(tKey);
    if (id) {
      if (explicitId) return openSlot(target, explicitId);
      try {
        return await openSlot(target, id);
      } catch {
        if (activeByTarget.get(tKey) === id) activeByTarget.delete(tKey);
      }
    }
    return loadCurrentSlot(target);
  }

  return { createSlot, resolveSlot };
}
