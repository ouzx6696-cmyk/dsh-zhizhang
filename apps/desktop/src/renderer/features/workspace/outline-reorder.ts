/** 三级纲要章节卡片拖拽与重排纯函数：保持章序号集合唯一、不发生冲突。 */
import type { ChapterOutlineItem } from "@zhizhang/fanqie";

function sortByPosition(items: readonly ChapterOutlineItem[]): ChapterOutlineItem[] {
  return [...items].sort((a, b) => a.position - b.position);
}

/** 交换两章纲要的序号与归属卷/幕槽位，返回按章号升序的新数组。 */
export function swapChapterOutlines(
  outlines: readonly ChapterOutlineItem[],
  posA: number,
  posB: number,
): ChapterOutlineItem[] {
  if (posA === posB) return sortByPosition(outlines);
  const itemA = outlines.find((o) => o.position === posA);
  const itemB = outlines.find((o) => o.position === posB);
  if (!itemA || !itemB) return sortByPosition(outlines);

  const swappedA: ChapterOutlineItem = {
    ...itemA,
    position: itemB.position,
    ...(itemB.volume !== undefined ? { volume: itemB.volume } : { volume: undefined }),
    ...(itemB.actId !== undefined ? { actId: itemB.actId } : { actId: undefined }),
  };
  const swappedB: ChapterOutlineItem = {
    ...itemB,
    position: itemA.position,
    ...(itemA.volume !== undefined ? { volume: itemA.volume } : { volume: undefined }),
    ...(itemA.actId !== undefined ? { actId: itemA.actId } : { actId: undefined }),
  };

  return sortByPosition(
    outlines.map((o) => (o.position === posA ? swappedA : o.position === posB ? swappedB : o)),
  );
}

/** 将章纲从 fromPos 拖拽插入到 toPos 处，沿现有章号序列顺移中间章节并同步目标卷/幕。 */
export function reorderChapterOutline(
  outlines: readonly ChapterOutlineItem[],
  fromPos: number,
  toPos: number,
): ChapterOutlineItem[] {
  if (fromPos === toPos) return sortByPosition(outlines);
  const sorted = sortByPosition(outlines);
  const fromIdx = sorted.findIndex((o) => o.position === fromPos);
  const toIdx = sorted.findIndex((o) => o.position === toPos);
  if (fromIdx === -1 || toIdx === -1) return sorted;

  const targetSlot = sorted[toIdx];
  const slots = sorted.map((item) => item.position);
  const reordered = [...sorted];
  const [moved] = reordered.splice(fromIdx, 1);
  const patchedMoved: ChapterOutlineItem = {
    ...moved,
    ...(targetSlot.volume !== undefined ? { volume: targetSlot.volume } : {}),
    ...(targetSlot.actId !== undefined ? { actId: targetSlot.actId } : {}),
  };
  reordered.splice(toIdx, 0, patchedMoved);

  return reordered.map((item, idx) => ({
    ...item,
    position: slots[idx],
  }));
}

/** 将某章纲要跨幕移动到目标幕；若当前章号不在目标幕范围内则分配幕内首个空闲章号。 */
export function moveOutlineToAct(
  outlines: readonly ChapterOutlineItem[],
  fromPos: number,
  targetVolume: number,
  targetAct: { id: string; startChapter: number; endChapter: number },
): ChapterOutlineItem[] {
  const sorted = sortByPosition(outlines);
  const item = sorted.find((o) => o.position === fromPos);
  if (!item) return sorted;

  const occupied = new Set(sorted.filter((o) => o.position !== fromPos).map((o) => o.position));
  let nextPos = item.position;
  const inRange =
    nextPos >= targetAct.startChapter && nextPos <= targetAct.endChapter && !occupied.has(nextPos);
  if (!inRange) {
    let picked: number | undefined;
    for (let pos = targetAct.startChapter; pos <= targetAct.endChapter; pos += 1) {
      if (!occupied.has(pos)) {
        picked = pos;
        break;
      }
    }
    if (picked === undefined) {
      const maxPos = sorted.reduce((m, o) => Math.max(m, o.position), targetAct.endChapter);
      picked = maxPos + 1;
    }
    nextPos = picked;
  }

  return sortByPosition(
    sorted.map((o) =>
      o.position === fromPos
        ? { ...o, position: nextPos, volume: targetVolume, actId: targetAct.id }
        : o,
    ),
  );
}
