import { randomUUID } from "node:crypto";
import { AppError } from "@zhizhang/core/errors";
import type { ToolCtx } from "@zhizhang/core/tool";
import type { PreparedChapter } from "../context/prepare-types.js";

interface Ticket extends Pick<
  PreparedChapter,
  "derivedFrom" | "targetHash" | "planRevision" | "contextProof"
> {
  work: string;
  chapterId: string;
  sessionId?: string;
  blocked?: string;
}
// 每轮及每条子分支有独立 ToolCtx。令牌随上下文释放，模型不能自行填写来源哈希。
// 跨分支复制 ToolCtx 也不得复用另一分支的上下文票据。
const registry = new WeakMap<ToolCtx, Map<string, Ticket>>();
export function recordContext(
  ctx: ToolCtx,
  work: string,
  chapterId: string,
  prepared: PreparedChapter,
  blocked?: string,
) {
  const tickets = registry.get(ctx) ?? new Map<string, Ticket>();
  registry.set(ctx, tickets);
  // A failed rebuild invalidates stale tickets for this chapter too. The
  // no-ID fallback must not turn a failed preparation into an unbound draft.
  for (const [key, ticket] of tickets) {
    if (
      ticket.work === work &&
      ticket.chapterId === chapterId &&
      ticket.sessionId === ctx.sessionId &&
      (blocked || ticket.blocked)
    )
      tickets.delete(key);
  }
  const id = randomUUID();
  tickets.set(id, {
    work,
    chapterId,
    sessionId: ctx.sessionId,
    derivedFrom: prepared.derivedFrom,
    targetHash: prepared.targetHash,
    planRevision: prepared.planRevision,
    contextProof: prepared.contextProof,
    blocked,
  });
  return blocked ? undefined : id;
}
export function contextForDraft(ctx: ToolCtx, work: string, chapterId: string, id?: string) {
  const tickets = registry.get(ctx);
  const valid = (item: Ticket) =>
    item.work === work && item.chapterId === chapterId && item.sessionId === ctx.sessionId;
  if (id) {
    const ticket = tickets?.get(id);
    if (!ticket || !valid(ticket))
      throw new AppError("storage.conflict", "上下文已失效，请重新执行 context_build");
    if (ticket.blocked) throw new AppError("gate.denied", ticket.blocked);
    return ticket;
  }
  const matches = [...(tickets?.values() ?? [])].filter(valid);
  if (matches[0]?.blocked) throw new AppError("gate.denied", matches[0].blocked);
  if (matches.length > 1)
    throw new AppError("input.invalid", "本章有多个上下文，请传入 context_build 返回的 contextId");
  return matches[0];
}
