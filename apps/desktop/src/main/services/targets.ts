/** 作品/文章列表与最近目标（recent.json）。 */
import path from "node:path";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { loadRecentTargets, normalizePathKey, recordRecentTarget } from "@zhizhang/core/fs";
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

async function enrichWork(
  work: Awaited<ReturnType<typeof fanqie.listWorks>>[number],
  options?: { readonly?: boolean },
): Promise<TargetItem> {
  const [chapters, bible] = await Promise.all([
    fanqie.listChapters(work.workPath, options).catch(() => []),
    fanqie.readBible(work.workPath).catch(() => undefined),
  ]);
  const wordCount = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
  const finalCount = chapters.filter((ch) => ch.status === "final").length;
  return {
    target: { mode: "fanqie", path: work.workPath },
    label: work.title,
    kind: "work",
    updated: work.created,
    wordCount,
    chapterCount: chapters.length,
    finalCount,
    pendingBible: bible?.pending.length ?? 0,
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
  const enrichedWorks = await Promise.all(works.map((work) => enrichWork(work, options)));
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
      },
      options,
    );
  }
  const row = await toutiao.readArticleRowCommand(target.path);
  if (!row)
    throw new AppError("input.not_found", `未找到文章：${target.path}`, { path: target.path });
  return {
    target,
    label: row.title,
    kind: "article",
    status: row.status,
    updated: row.updatedAt,
    genre: row.genre,
    ...(typeof row.qaScore === "number" ? { qaScore: row.qaScore } : {}),
  };
}

function isInsideWorkspace(workspaceRoot: string, entryPath: string): boolean {
  const rel = path.relative(normalizePathKey(workspaceRoot), normalizePathKey(entryPath));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export async function recentTargets(
  roots: WorkspaceRoots,
  options?: { stateRoot?: string; readonly?: boolean },
): Promise<TargetItem[]> {
  if (!roots.fanqie) return [];
  const workspaceRoot = path.dirname(roots.fanqie);
  const entries = (await loadRecentTargets(undefined, options?.stateRoot).catch(() => [])).filter(
    (entry) => isInsideWorkspace(workspaceRoot, entry.path),
  );
  const hasToutiao = entries.some((entry) => entry.mode === "toutiao");
  const toutiaoById = hasToutiao
    ? new Map(
        (await toutiao.listArticleRowsCommand(roots.toutiao).catch(() => ({ rows: [] }))).rows.map(
          (row) => [row.id, row],
        ),
      )
    : undefined;
  const resolved = await Promise.all(
    entries.map(async (entry): Promise<TargetItem | undefined> => {
      if (!isMode(entry.mode)) return undefined;
      if (entry.mode === "toutiao" && toutiaoById) {
        const row = toutiaoById.get(path.basename(entry.path));
        if (!row) return undefined;
        return articleRowToTargetItem({ mode: "toutiao", path: entry.path }, row);
      }
      return describeTarget({ mode: entry.mode, path: entry.path }, roots, options).catch(
        () => undefined,
      );
    }),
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
