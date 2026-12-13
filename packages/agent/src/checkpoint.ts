import { isAppError } from "@zhizhang/core/errors";
import type { CompactOptions } from "./compact.js";
import type { CompactResult } from "./contracts.js";
import type { ConversationStore } from "./history.js";
import type { ConversationFile } from "./types.js";

/**
 * 节点、提案、压缩状态和 usage 均采用替换而非原地修改。仅复制会被树操作
 * 原地改动的索引和分支元数据，不对长正文、工具载荷或供应商 raw 做深克隆。
 */
export function conversationDraft(base: ConversationFile): ConversationFile {
  return {
    ...base,
    nodes: { ...base.nodes },
    branches: base.branches.map((branch) => ({ ...branch })),
  };
}

/** 发布点只在持久化成功之后。运行中的草稿和后续视图不共享可变索引。 */
export async function publishCheckpoint(
  store: Pick<ConversationStore, "save">,
  state: { conversation: ConversationFile },
  draft: ConversationFile,
  makeCurrent = false,
): Promise<void> {
  await store.save(draft, makeCurrent);
  state.conversation = conversationDraft(draft);
}

/**
 * 隔离草稿执行自动压缩：若压缩期间作者并发裁决提案导致 storage.conflict，
 * 不污染主 conv 也不打断当前生成轮次，自动在最新裁决快照上重试一次或安全跳过。
 */
export async function runIsolatedAutoCompact<TState extends { conversation: ConversationFile }>(
  runCompact: (
    state: TState,
    draft: ConversationFile,
    system: string,
    options?: CompactOptions,
  ) => Promise<CompactResult>,
  state: TState,
  conv: ConversationFile,
  system: string,
  options: CompactOptions,
  required: boolean,
): Promise<CompactResult | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const isolated = conversationDraft(conv);
    try {
      const res = await runCompact(state, isolated, system, options);
      Object.assign(conv, isolated);
      return res;
    } catch (err) {
      if (isAppError(err, "storage.conflict")) {
        conv.proposalDecisions = state.conversation.proposalDecisions;
        if (attempt === 0) continue;
        if (!required) return undefined;
      }
      throw err;
    }
  }
  return undefined;
}
