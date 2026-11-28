/**
 * 当前作品/文章的轻量创作画像：注入到助手系统提示词（约 120 tokens），
 * 让助手首轮即感知本书题材、节奏档位、主线冲突与已生效的个人风格规则。
 */
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { readJson } from "@zhizhang/core/fs";
import type { LockService } from "@zhizhang/core/lock";
import { arr, lit, obj, opt, str } from "@zhizhang/core/schema";
import { createBibleStore } from "@zhizhang/fanqie";
import { commands } from "@zhizhang/toutiao";
import type { Target } from "../../shared/views.js";

const PACE_LABELS = {
  fast: "快爽",
  steady: "稳推",
  slow: "慢燃",
} as const;

const CardSummarySchema = obj(
  {
    genre: opt(str()),
    pace: opt(lit("fast", "steady", "slow")),
    hook: opt(str()),
    readerPromise: opt(str()),
  },
  { strict: false },
);

const FoundationSummarySchema = obj(
  {
    coreConflict: opt(str()),
    locks: opt(arr(str())),
  },
  { strict: false },
);

function inferPaceLabel(pace?: "fast" | "steady" | "slow", genre?: string): string {
  if (pace) return PACE_LABELS[pace];
  if (genre && /悬疑|灵异|刑侦|温情|群像|文艺|慢热/.test(genre)) return PACE_LABELS.slow;
  if (genre && /权谋|经营|种田|都市日常|言情|历史|谍战|职场/.test(genre)) return PACE_LABELS.steady;
  return PACE_LABELS.fast;
}

export async function loadTargetCreativeProfile(
  target: Target,
  locks: LockService,
): Promise<string | undefined> {
  if (target.mode === "fanqie") {
    const [card, foundation, bible] = await Promise.all([
      readJson(path.join(target.path, "plan", "card.json"), CardSummarySchema).catch(
        () => undefined,
      ),
      readJson(path.join(target.path, "plan", "foundation.json"), FoundationSummarySchema).catch(
        () => undefined,
      ),
      createBibleStore(locks, systemClock)
        .read(target.path)
        .catch(() => undefined),
    ]);
    const lines: string[] = [];
    const paceLabel = inferPaceLabel(card?.pace, card?.genre);
    if (card?.genre) lines.push(`- 题材与节奏：${card.genre}（${paceLabel}档）`);
    else lines.push(`- 节奏档位：${paceLabel}档`);
    const promise = card?.readerPromise?.trim() || card?.hook?.trim();
    if (promise) lines.push(`- 核心看点：${promise.slice(0, 120)}`);
    if (foundation?.coreConflict?.trim()) {
      lines.push(`- 主线冲突：${foundation.coreConflict.trim().slice(0, 120)}`);
    }
    const locksList = (foundation?.locks ?? []).filter(Boolean).slice(0, 3);
    if (locksList.length > 0) lines.push(`- 硬约束：${locksList.join("；")}`);
    const rules = (bible?.style.rules ?? []).slice(0, 5);
    if (rules.length > 0) {
      lines.push(
        `- 已生效个人风格规则：${rules.map((r) => `${r.condition}→${r.change}`).join("；")}`,
      );
    }
    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  const { rows } = await commands
    .listArticleRowsCommand(path.dirname(target.path))
    .catch(() => ({ rows: [] }));
  const row = rows.find((r) => r.id === path.basename(target.path));
  if (!row) return undefined;
  const parts = [`体裁：${row.genre}`, `状态：${row.status}`];
  if (row.qaScore !== undefined) parts.push(`最近质检：${row.qaScore} 分`);
  return `- ${parts.join("；")}`;
}
