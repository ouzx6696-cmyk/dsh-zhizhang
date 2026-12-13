/** 作品/文章列表与最近目标（recent.json）。 */
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  isPathInside,
  loadRecentTargets,
  mapFiles,
  readTextIfExists,
  recordRecentTarget,
} from "@zhizhang/core/fs";
import { commands as fanqie } from "@zhizhang/fanqie";
import { commands as toutiao } from "@zhizhang/toutiao";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import type { Target, TargetItem, WorkspaceRoots } from "../../shared/views.js";
import { isMode } from "../modes.js";

function articleRowToTargetItem(target: Target, row: ArticleRowView): TargetItem {
  return {
    target,
    label: row.title,
    kind: "article",
    status: row.status,
    updated: row.updatedAt,
    genre: row.genre,
    ...(row.qaScore !== undefined ? { qaScore: row.qaScore } : {}),
  };
}

// 每部作品内部已有分批读取；外层限制同时扫描的书数，且保持列表顺序。
const WORK_SCAN_LIMIT = 4;

const PREMISE_HEADING_LABEL = /^(?:作品简介|故事简介|简介|核心卖点|premise|synopsis)[:：]?$/i;

export function compactPremise(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const withoutFrontmatter = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const cleaned = withoutFrontmatter
    .slice(0, 4096)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const stripped = line
        .replace(/^#+\s*/, "")
        .replace(/^>\s*/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/[*_`~]/g, "")
        .trim();
      return !stripped || /^[-=]{3,}$/.test(stripped) || PREMISE_HEADING_LABEL.test(stripped)
        ? ""
        : stripped;
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  const chars = Array.from(cleaned);
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : cleaned;
}

async function enrichWork(
  work: Awaited<ReturnType<typeof fanqie.listWorks>>[number],
  options?: { readonly?: boolean },
): Promise<TargetItem> {
  const [chapters, bible, rawPremise] = await Promise.all([
    fanqie.listChapters(work.workPath, options).catch(() => undefined),
    fanqie.readBible(work.workPath).catch(() => undefined),
    readTextIfExists(path.join(work.workPath, "plan", "premise.md")).catch(() => undefined),
  ]);
  const premise = compactPremise(rawPremise);
  return {
    target: { mode: "fanqie", path: work.workPath },
    label: work.title,
    ...(premise ? { premise } : {}),
    kind: "work",
    updated: work.updatedAt ?? work.created,
    // 册级故障不拖垮整个书架，缺失计数也不等于一部零章作品。
    ...(chapters
      ? {
          wordCount: chapters.reduce((sum, ch) => sum + ch.wordCount, 0),
          chapterCount: chapters.length,
          finalCount: chapters.filter((ch) => ch.status === "final").length,
        }
      : {}),
    ...(bible ? { pendingBible: bible.pending.length } : {}),
    profile: work.profile,
    ...(work.scale ? { scale: work.scale } : {}),
    ...(work.tags ? { tags: work.tags } : {}),
    ...(work.pinned !== undefined ? { pinned: work.pinned } : {}),
    ...(work.archived !== undefined ? { archived: work.archived } : {}),
  };
}

export async function listTargets(
  roots: WorkspaceRoots,
  options?: { readonly?: boolean },
): Promise<TargetItem[]> {
  if (!roots.fanqie) return [];
  const [works, { rows }] = await Promise.all([
    fanqie.listWorks(roots.fanqie),
    toutiao.listArticleRowsCommand(roots.toutiao),
  ]);
  const enrichedWorks = await mapFiles(works, (work) => enrichWork(work, options), WORK_SCAN_LIMIT);
  return [
    ...enrichedWorks,
    ...rows.map((row) =>
      articleRowToTargetItem({ mode: "toutiao", path: path.join(roots.toutiao, row.id) }, row),
    ),
  ];
}

export async function describeTarget(
  target: Target,
  roots: WorkspaceRoots,
  options?: { readonly?: boolean },
): Promise<TargetItem> {
  if (target.mode === "fanqie") {
    if (path.resolve(target.path) === path.resolve(roots.library)) {
      return { target, label: path.basename(target.path), kind: "library" };
    }
    const meta = await fanqie.getWork(target.path);
    return enrichWork(
      {
        id: meta.id,
        title: meta.title,
        workPath: target.path,
        grade: meta.grade,
        profile: meta.profile,
        scale: meta.scale,
        tags: meta.tags,
        pinned: meta.pinned,
        archived: meta.archived,
        targetTotalWords: meta.targetTotalWords,
        created: meta.created,
        ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      },
      options,
    );
  }
  if (target.mode !== "toutiao") {
    throw new AppError("input.invalid", `不支持的写作模式：${String(target.mode)}`, {
      mode: String(target.mode),
    });
  }
  const row = await toutiao.readArticleRowCommand(target.path);
  if (!row)
    throw new AppError("input.not_found", `未找到文章：${target.path}`, { path: target.path });
  return articleRowToTargetItem(target, row);
}

export async function recentTargets(
  roots: WorkspaceRoots,
  options?: { stateRoot?: string; readonly?: boolean },
): Promise<TargetItem[]> {
  if (!roots.fanqie) return [];
  const workspaceRoot = path.dirname(roots.fanqie);
  const entries = (await loadRecentTargets(undefined, options?.stateRoot).catch(() => [])).filter(
    (entry) => isPathInside(workspaceRoot, entry.path, { strict: true }),
  );
  const hasToutiao = entries.some((entry) => entry.mode === "toutiao");
  const toutiaoById = hasToutiao
    ? new Map(
        (await toutiao.listArticleRowsCommand(roots.toutiao).catch(() => ({ rows: [] }))).rows.map(
          (row) => [row.id, row],
        ),
      )
    : undefined;
  const resolved = await mapFiles(
    entries,
    async (entry): Promise<TargetItem | undefined> => {
      if (!isMode(entry.mode)) return undefined;
      if (entry.mode === "toutiao" && toutiaoById) {
        const row = toutiaoById.get(path.basename(entry.path));
        if (!row) return undefined;
        return articleRowToTargetItem({ mode: "toutiao", path: entry.path }, row);
      }
      return describeTarget({ mode: entry.mode, path: entry.path }, roots, options).catch(
        () => undefined,
      );
    },
    WORK_SCAN_LIMIT,
  );
  return resolved.filter((item): item is TargetItem => item !== undefined);
}

export async function rememberTarget(
  item: TargetItem,
  clock: Clock,
  stateRoot?: string,
): Promise<void> {
  await recordRecentTarget(
    { mode: item.target.mode, path: item.target.path, title: item.label },
    clock.iso(),
    undefined,
    stateRoot,
  );
}
