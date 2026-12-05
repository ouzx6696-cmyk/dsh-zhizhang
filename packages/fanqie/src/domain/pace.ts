export const BOOK_PACES = ["fast", "steady", "slow", "layered"] as const;

export type BookPace = (typeof BOOK_PACES)[number];

export const PACE_LABELS: Record<BookPace, string> = {
  fast: "快爽",
  steady: "稳推",
  slow: "慢燃",
  layered: "叠档",
};

/** 按题材与 genres-35.md 分档表推导默认节奏档位。 */
export function inferPaceFromGenre(genre?: string): BookPace {
  if (!genre) return "fast";
  if (/悬疑脑洞|无限流|规则怪谈|叠档|副本|惊悚脑洞/.test(genre)) return "layered";
  if (/历史脑洞/.test(genre)) return "fast";
  if (/都市日常|长生日常|温情|群像|文艺|慢热/.test(genre)) return "slow";
  if (
    /悬疑刑侦|悬疑灵异|悬疑|权谋|经营|种田|言情|宫斗|宅斗|历史|谍战|职场|年代|西幻|西方奇幻|衍生|领主|基建/.test(
      genre,
    )
  ) {
    return "steady";
  }
  return "fast";
}
