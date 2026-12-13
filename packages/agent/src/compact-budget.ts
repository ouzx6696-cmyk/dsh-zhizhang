import { AppError } from "@zhizhang/core/errors";
import type { CompactBinding } from "./compact.js";
import type { StructuredCompactionState } from "./compaction-state.js";
import { contextTokens } from "./projection.js";
import { COMPACT_SYSTEM } from "./prompt.js";
import { requestOverhead } from "./round.js";

function clampTranscript(lines: string[], maxChars: number): string {
  const fullLength = lines.reduce((n, line) => n + line.length + 1, -1);
  if (fullLength <= maxChars) return lines.join("\n");
  const checkpointLine = lines.findLast(
    (line) => line.startsWith("检查点：") && line.length + 160 < maxChars,
  );
  const kept: string[] = [];
  let budget = maxChars - (checkpointLine ? checkpointLine.length + 40 : 0) - 80;
  for (let i = lines.length - 1; i >= 0 && budget > 0; i--) {
    const line = lines[i];
    if (line.length + 1 <= budget) {
      kept.push(line);
      budget -= line.length + 1;
    } else {
      // 不跳过最近一条长消息去拼接更早片段；保留角色和尾部收束。
      if (budget >= 24) kept.push(line.slice(0, 8) + "…" + line.slice(-(budget - 9)));
      break;
    }
  }
  kept.reverse();
  const prefix = ["…（更早的对话片段已按摘要模型窗口截断）"];
  if (checkpointLine && !kept.includes(checkpointLine)) prefix.push(checkpointLine);
  return [...prefix, ...kept].join("\n");
}

function buildSynthesizerInput(
  prev: StructuredCompactionState | undefined,
  transcript: string,
  instructions?: string,
): string {
  const parts: string[] = [];
  if (instructions?.trim()) parts.push(`压缩要求：${instructions.trim()}`);
  if (prev) {
    parts.push(
      `上一纪元已锁定状态（请在此基础上增量合并，绝不丢弃仍生效的 lockedDecisions）：\n${JSON.stringify(
        {
          activeTask: prev.activeTask,
          scopeSummary: prev.scopeSummary,
          lockedDecisions: prev.lockedDecisions,
          continuityFacts: prev.continuityFacts,
          openNextSteps: prev.openNextSteps,
        },
      )}`,
    );
  }
  parts.push(transcript);
  return parts.join("\n\n");
}

/** 使用摘要档实际模型测量完整请求，不截断上纪元 JSON 或作者指令。 */
export function fitSummaryInput(
  binding: CompactBinding,
  prev: StructuredCompactionState | undefined,
  lines: string[],
  instructions?: string,
): string {
  const window = binding.contextWindow ?? 128_000;
  const limit = window - requestOverhead(1) - Math.min(256, binding.maxTokens);
  const fits = (text: string) =>
    contextTokens(
      COMPACT_SYSTEM,
      [{ role: "user", id: "estimate", at: 0, text }],
      [],
      binding.model,
    ) <= limit;
  const fixed = buildSynthesizerInput(prev, "", instructions);
  if (fits(fixed)) {
    let low = 112;
    let high = Math.min(
      lines.reduce((n, line) => n + line.length + 1, 0),
      window * 6,
    );
    let text = buildSynthesizerInput(prev, clampTranscript(lines, high), instructions);
    if (fits(text)) return text;
    let selected: string | undefined;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      text = buildSynthesizerInput(prev, clampTranscript(lines, mid), instructions);
      if (fits(text)) {
        selected = text;
        low = mid + 1;
      } else high = mid - 1;
    }
    if (selected) return selected;
  }
  throw new AppError(
    "model.context_overflow",
    "摘要模型窗口不足以容纳既有约束与压缩要求，请缩短要求或调整模型窗口",
  );
}
