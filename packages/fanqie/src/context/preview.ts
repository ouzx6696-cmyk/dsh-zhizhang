import { assembleChapterContext } from "./prepare.js";
import type {
  ChapterContextRequest,
  ContextOptions,
  ContextPreviewResult,
  PreparedChapter,
} from "./prepare-types.js";

export async function previewChapterContext(
  workPath: string,
  req: ChapterContextRequest,
  options: ContextOptions = {},
): Promise<ContextPreviewResult> {
  const prepared = await assembleChapterContext(workPath, req, options);
  return describePreparedContext(req, prepared);
}

export function describePreparedContext(
  req: ChapterContextRequest,
  prepared: PreparedChapter,
): ContextPreviewResult {
  const { resolvedPlan: rp } = prepared;
  return {
    chapterId: req.chapterId,
    position: prepared.position,
    sources: prepared.sources,
    opening: prepared.opening,
    continuation: prepared.continuation,
    boundary: prepared.boundary,
    exclusions: prepared.exclusions,
    title: prepared.existingTitle ?? req.chapterId,
    targetWords: prepared.targetWords,
    grade: prepared.grade,
    pace: prepared.pace,
    outlineSource: rp.outlineSource,
    ...(rp.volume
      ? {
          volumeTitle: /^第[\d一二三四五六七八九十百]+卷/.test(rp.volume.title)
            ? rp.volume.title
            : `第${rp.volume.volume}卷 ${rp.volume.title}`,
        }
      : {}),
    ...(rp.act ? { actTitle: rp.act.title } : {}),
    ...(rp.actProgress
      ? { actProgress: `第 ${rp.actProgress.index}/${rp.actProgress.total} 章` }
      : {}),
    ...((req.purpose ?? "draft") !== "draft" && rp.nextChapter
      ? { nextChapterTitle: `第${rp.nextChapter.position}章 ${rp.nextChapter.title}` }
      : {}),
    diagnostics: prepared.diagnostics,
  };
}
