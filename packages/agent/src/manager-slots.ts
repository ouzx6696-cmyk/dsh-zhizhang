/**
 * SessionManager 运行槽缓存与并发加载去重：
 * - 按 sKey 合并并发显式打开（loadingSlots）；
 * - 按 tKey 合并冷启动 current(target) 并发加载（loadingCurrent），避免重复创建初始会话。
 */
import type { ModeTarget } from "@zhizhang/core/agent";
import type { SessionDeps, TargetState } from "./turn-runner.js";
import type { ConversationFile } from "./types.js";

const MAX_CACHED_SLOTS = 32;

export interface SlotRegistry<TTarget extends ModeTarget = ModeTarget> {
  evictIdleSlots(keep?: string): void;
  createSlot(target: TTarget, conversation: ConversationFile): TargetState<TTarget>;
  resolveSlot(target: TTarget, explicitId?: string): Promise<TargetState<TTarget>>;
}

export function createSlotRegistry<TTarget extends ModeTarget = ModeTarget>(
  deps: SessionDeps<TTarget>,
  states: Map<string, TargetState<TTarget>>,
  activeByTarget: Map<string, string>,
  keyOf: (target: TTarget) => string,
  slotKeyOf: (target: TTarget, conversationId: string) => string,
  reserved: (target: string, id: string) => boolean = () => false,
): SlotRegistry<TTarget> {
  const loadingSlots = new Map<string, Promise<TargetState<TTarget>>>();
  const loadingCurrent = new Map<string, Promise<TargetState<TTarget>>>();

  function evictIdleSlots(keep?: string): void {
    if (states.size <= MAX_CACHED_SLOTS) return;
    for (const [k, s] of states) {
      if (states.size <= MAX_CACHED_SLOTS) break;
      if (
        k !== keep &&
        !s.busy &&
        !reserved(keyOf(s.target), s.conversation.id) &&
        (s.conversation.activeLeafId || activeByTarget.get(keyOf(s.target)) !== s.conversation.id)
      )
        states.delete(k);
    }
  }

  function createSlot(target: TTarget, conversation: ConversationFile): TargetState<TTarget> {
    const sKey = slotKeyOf(target, conversation.id);
    const existing = states.get(sKey);
    if (existing) return existing;
    const slot: TargetState<TTarget> = {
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
    evictIdleSlots(sKey);
    return slot;
  }

  function openSlot(target: TTarget, id: string): Promise<TargetState<TTarget>> {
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

  function loadCurrentSlot(target: TTarget): Promise<TargetState<TTarget>> {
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

  async function resolveSlot(target: TTarget, explicitId?: string): Promise<TargetState<TTarget>> {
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

  return { createSlot, resolveSlot, evictIdleSlots };
}
