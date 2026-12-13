import { readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import type { BookCardOutput, ChapterOutlineItem } from "../domain/plan-schemas.js";

/** Prefer an explicit reader contract over an inferred one. Treat an initial idea as provisional. */
export async function resolveReaderPromise(work: string, card?: BookCardOutput) {
  const choices = [
    ["readerPromise", card?.readerPromise],
    ["hook", card?.hook],
    [
      "sellingPoints",
      card?.sellingPoints
        .map((point) => point.trim())
        .filter(Boolean)
        .join("；"),
    ],
  ] as const;
  for (const [source, value] of choices) if (value?.trim()) return anchor(source, value);
  const premise = await readTextIfExists(
    await resolveResourcePathAsync(work, "plan", "premise.md"),
  );
  return premise?.trim() ? anchor("premise", premise) : undefined;
}

function anchor(source: string, raw: string) {
  const compact = raw.trim().replace(/\s+/g, " ");
  const chars = Array.from(compact);
  return {
    source,
    text: chars.slice(0, 320).join(""),
    truncated: chars.length > 320,
    provisional: source !== "readerPromise",
  };
}

export function promiseCheckpoint(position: number, outlines: readonly ChapterOutlineItem[]) {
  const current = outlines.find((o) => o.position === position);
  const due = outlines.filter(
    (o) => o.position < position && o.deferUntil === position && o.deferReason?.trim(),
  );
  const schedule =
    current?.deferUntil && current.deferUntil > position && current.deferReason?.trim()
      ? { until: current.deferUntil, reason: current.deferReason.trim() }
      : undefined;
  return {
    choice: current?.promiseChoice?.trim() || undefined,
    consequence: current?.promiseConsequence?.trim() || undefined,
    schedule,
    invalidDeferral: Boolean(current?.deferUntil || current?.deferReason?.trim()) && !schedule,
    due: due.map((o) => ({
      from: o.position,
      reason: o.deferReason,
      expected: o.promiseConsequence,
    })),
  };
}

/**
 * 按需激活（Opt-in）承诺复核提示：
 * 仅当作品书卡显式填写了 readerPromise，或当章/过往章纲填写了四项承诺与暂缓字段时才注入，
 * 避免向未使用承诺体系的常规长篇固定追加额外提示词。
 */
export function checkpointPrompt(
  position: number,
  outlines: readonly ChapterOutlineItem[],
  card?: BookCardOutput,
): string {
  const point = promiseCheckpoint(position, outlines);
  const hasExplicitContract = Boolean(
    card?.readerPromise?.trim() ||
    point.choice ||
    point.consequence ||
    point.schedule ||
    point.invalidDeferral ||
    point.due.length > 0,
  );
  if (!hasExplicitContract) return "";
  return [
    "【本章承诺复核 · 仅供构思，不写入正文】",
    position === 1
      ? "第一屏让人物面对什么选择？哪一处让人想看这本书独有的事？"
      : "上章改变了什么？哪项本书独有的约束改变了人物这次的选择或代价？",
    "拿掉账目或器物细节，人物的下一步还一样吗？若不影响行动、关系或声音就收短。允许铺垫，勿为打卡制造反转。",
    ...point.due
      .slice(0, 3)
      .map((d) => "第" + d.from + "章延至本章，核对：" + (d.expected || d.reason)?.slice(0, 150)),
    point.due.length > 3 ? "另有 " + (point.due.length - 3) + " 项本章到期，请回看章纲。" : "",
    point.invalidDeferral ? "暂缓缺少缘由或未来章号，请作者确认回收位置。" : "",
  ]
    .filter(Boolean)
    .join("\n");
}
