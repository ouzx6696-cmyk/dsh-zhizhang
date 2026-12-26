import { renderContextPacket, type ContextPacket } from "@zhizhang/core/agent";
import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextDiagnostics } from "./format.js";

/** Recount the actual text including separators and the locked continuation anchor.
 * Leave required material intact: a short budget produces a readable preview, not a write ticket.
 */
export function finalizeContext(
  packet: ContextPacket,
  diagnostics: ContextDiagnostics,
  budget: number,
  position: number,
  hasPrevious: boolean,
  ambiguous: boolean,
  extraBlockers: readonly string[] = [],
) {
  const rendered = renderContextPacket(packet);
  const prefixTokens = estimateTokensRaw(rendered.system);
  const suffixTokens = estimateTokensRaw(rendered.user);
  const estimate = prefixTokens + suffixTokens;
  const overBy = Math.max(0, estimate - budget);
  const blockers: string[] = [];
  blockers.push(...extraBlockers);
  if (overBy)
    blockers.push(
      "上下文预计超出 " + overBy + " tokens，请增大 budgetTokens 或减少可选资料后重新装包。",
    );
  if (position > 1) {
    if (ambiguous) blockers.push("存在同号上章，请先确定采用稿。");
    else if (!hasPrevious) blockers.push("紧邻上章缺失或为空，请先补齐或指定上章试读路线。");
    else if (!packet.suffix.some((item) => item.id === "l1-continuity"))
      blockers.push("前章交接未能放入预算，请调整预算后重试。");
  }
  packet.estimate = estimate;
  Object.assign(diagnostics, {
    prefixTokens,
    suffixTokens,
    estimate,
    budget,
    utilization: budget > 0 ? Number((estimate / budget).toFixed(3)) : 0,
    overBy,
    canStage: !blockers.length,
    blockers,
    degraded: Boolean(diagnostics.degraded || blockers.length || packet.omitted.length),
  });
}
