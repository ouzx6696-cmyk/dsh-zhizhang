import type { Bible, BibleHotState } from "./types.js";
import { appliesAt } from "./scope.js";

/** 单一时间片热态读取：仅返回截至目标章（asOfChapter <= position）有效的动态热态账，杜绝未来信息泄露。 */
export function hotStateAsOf(
  bible: Pick<Bible, "hotState"> | undefined,
  position: number,
): BibleHotState | undefined {
  const hot = bible?.hotState;
  return hot && hot.asOfChapter <= position && appliesAt(hot, position) ? hot : undefined;
}

/** 精确接缝跨多日跳跃警示：仅当热态账恰好记录在上一章（asOfChapter === prevPosition）时生效，避免整幕误污染。 */
export function seamTimeJumpWarning(
  bible: Pick<Bible, "hotState"> | undefined,
  prevPosition: number,
): string | undefined {
  const hot = hotStateAsOf(bible, prevPosition);
  return hot?.asOfChapter === prevPosition ? hot.timeJumpWarning : undefined;
}

export interface HotStateHealth {
  present: boolean;
  asOfChapter: number;
  estimatedLines: number;
  maxLines: number;
  staleChapters: number;
  needsSettlement: boolean;
  reasons: string[];
}

/** 评估单一动态热态账是否逼近 60 行红线或滞后正文 >= 3 章，提示执行三向沉降。 */
export function assessHotStateHealth(
  hotState: BibleHotState | undefined,
  latestChapterPos: number,
): HotStateHealth {
  const maxLines = 60;
  if (!hotState) {
    const stale = Math.max(0, latestChapterPos);
    return {
      present: false,
      asOfChapter: 0,
      estimatedLines: 0,
      maxLines,
      staleChapters: stale,
      needsSettlement: latestChapterPos >= 3,
      reasons:
        latestChapterPos >= 3 ? [`已写至第 ${latestChapterPos} 章，尚未建立单一动态热态账。`] : [],
    };
  }
  const wrapLines = (text: string) =>
    text.trim() ? Math.max(1, Math.ceil(text.trim().length / 44)) : 0;
  const estimatedLines =
    2 +
    wrapLines(hotState.storyClock) +
    wrapLines(hotState.timeJumpWarning ?? "") +
    wrapLines(hotState.freezeFrame) +
    Math.ceil(hotState.presentCast.length / 4) +
    Math.ceil(hotState.awayCast.length / 4) +
    hotState.resourceLedger.length * 2 +
    hotState.recentHookCadence.length;
  const staleChapters = Math.max(0, latestChapterPos - hotState.asOfChapter);
  const reasons: string[] = [];
  if (estimatedLines > maxLines) {
    reasons.push(`热态账估算 ${estimatedLines} 行，已超出 ${maxLines} 行红线，建议立即三向沉降。`);
  } else if (estimatedLines >= 52) {
    reasons.push(`热态账估算 ${estimatedLines}/${maxLines} 行，逼近红线，建议本幕末执行三向沉降。`);
  }
  if (staleChapters >= 3) {
    reasons.push(`热态账停留在第 ${hotState.asOfChapter} 章，已滞后最新正文 ${staleChapters} 章。`);
  }
  return {
    present: true,
    asOfChapter: hotState.asOfChapter,
    estimatedLines,
    maxLines,
    staleChapters,
    needsSettlement: reasons.length > 0,
    reasons,
  };
}
