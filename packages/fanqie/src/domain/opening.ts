import type { BookPace } from "./pace.js";

export type OpeningRoute = "trial" | "first" | "early" | "continuation";
const pacing: Record<BookPace, string> = {
  fast: "在动作里让读者看见目标与阻碍，不用背景介绍拖延选择。",
  slow: "用有辨识度的日常细节和轻微失衡带出人物，不强加反转。",
  steady: "让动机和现实约束先成立，再以一个选择推进局面。",
  layered: "留下一处可回看的线索，明确当前视角知道什么。",
};
export function openingGuide(input: {
  position: number;
  pace: BookPace;
  genre?: string;
  hasSample?: boolean;
  continuing?: boolean;
  trial?: boolean;
  previousHan?: number;
}) {
  const opening =
    input.position <= 3 || (input.previousHan !== undefined && input.previousHan < 20_000);
  const route: OpeningRoute = input.trial
    ? "trial"
    : input.continuing || !opening
      ? "continuation"
      : input.position <= 1
        ? "first"
        : "early";
  const intent = {
    trial: "只写一个可独立阅读的开篇自然段，不写标题、提纲或点评。",
    first: "首章先建立人物处境和本书的阅读期待，避免一次交代完整世界观。",
    early: "承接上章的行动后果，兑现一项首章期待，并给出下一步行动。",
    continuation: "先核对上文的地点、时间与未完成动作，避免重演上一场戏。",
  }[route];
  const realism = /现实|职场|年代|都市日常/.test(input.genre ?? "")
    ? "核对职业、收支和生活细节的现实可行性。"
    : "";
  const voice = input.hasSample
    ? "参照作者样段的句长、停顿和称呼，不照抄原句。"
    : "保持叙述视角和人物用词一致。";
  const extra = opening && input.continuing ? "仍在开篇阶段，沿断点推进阅读期待，不重写起笔。" : "";
  return {
    route,
    opening,
    continuation: Boolean(input.continuing),
    guide: [intent, extra, pacing[input.pace], realism, voice].filter(Boolean).join(""),
  };
}
