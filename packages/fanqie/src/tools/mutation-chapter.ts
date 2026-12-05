import { AppError } from "@zhizhang/core/errors";
import { readChapter } from "../commands/chapter.js";
import { findExistingChapterId } from "../commands/chapter-history.js";

const VERDICT_LABEL = { pass: "通过（可定稿）", revise: "需修订", reject: "退回重写" } as const;

export interface ChapterMutationInput {
  kind: "chapter.create" | "chapter.review" | "chapter.finalize" | "chapter.merge";
  title?: string;
  chapterId?: string;
  chapterTitle?: string;
  reviewVerdict?: "pass" | "revise" | "reject";
  reviewQuotes?: string[];
  sourceChapterIds?: string[];
  renumberSubsequent?: boolean;
}

export interface MutationProposalOutput {
  proposal: {
    id: string;
    kind: string;
    title: string;
    summary: string;
    fields: Array<{ label: string; value: string }>;
    payload: Record<string, unknown>;
  };
}

/**
 * 构建章节类正式真源变更提案（新建、审读、定稿、合章）。
 * - chapter.create：生成前校验 chapters/ 目录（含大小写不敏感别名），已存在直接拒建。
 * - chapter.review / chapter.finalize：强制读取当前章节 revision 写入 payload.base。
 * - chapter.merge：显式展示 renumberSubsequent 字段。
 */
export async function buildChapterMutationProposal(
  work: string,
  args: ChapterMutationInput,
  makeId: () => string,
): Promise<MutationProposalOutput> {
  if (args.kind === "chapter.create") {
    const chapter = args.chapterId?.trim() ?? "";
    const title = args.chapterTitle?.trim() || args.title?.trim() || "";
    if (!chapter) {
      throw new AppError("input.invalid", "chapter.create 缺少 chapterId", {
        field: "chapterId",
      });
    }
    const existing = await findExistingChapterId(work, chapter);
    if (existing) {
      throw new AppError(
        "storage.conflict",
        `章节 ${existing.existingId} 已存在，不能再发起新建章节提案`,
        { chapterId: chapter, existingId: existing.existingId },
      );
    }
    return {
      proposal: {
        id: makeId(),
        kind: "fanqie.chapter",
        title: `新建章节：${title || chapter}`,
        summary: `编号 ${chapter}`,
        fields: [
          { label: "章节编号", value: chapter },
          ...(title ? [{ label: "章节标题", value: title }] : []),
        ],
        payload: { chapter, title },
      },
    };
  }

  if (args.kind === "chapter.review") {
    const chapter = args.chapterId?.trim() ?? "";
    const verdict = args.reviewVerdict ?? "pass";
    if (!chapter) {
      throw new AppError("input.invalid", "chapter.review 缺少 chapterId", {
        field: "chapterId",
      });
    }
    const doc = await readChapter(work, chapter);
    const quotes = args.reviewQuotes ?? [];
    const quoteDisplay =
      quotes.length <= 3
        ? quotes.join("；")
        : `${quotes.slice(0, 3).join("；")}（共 ${quotes.length} 条，展开完整载荷查看全部）`;
    return {
      proposal: {
        id: makeId(),
        kind: "fanqie.chapter.review",
        title: args.title?.trim() || `记录审读结论：${chapter}`,
        summary: `审读判定：${VERDICT_LABEL[verdict]}`,
        fields: [
          { label: "目标章节", value: chapter },
          { label: "基于版本", value: doc.meta.revision },
          { label: "审读结论", value: VERDICT_LABEL[verdict] },
          ...(quotes.length
            ? [{ label: `红笔摘录（共 ${quotes.length} 条）`, value: quoteDisplay }]
            : []),
        ],
        payload: { chapter, verdict, quotes, base: doc.meta.revision },
      },
    };
  }

  if (args.kind === "chapter.finalize") {
    const chapter = args.chapterId?.trim() ?? "";
    if (!chapter) {
      throw new AppError("input.invalid", "chapter.finalize 缺少 chapterId", {
        field: "chapterId",
      });
    }
    const doc = await readChapter(work, chapter);
    return {
      proposal: {
        id: makeId(),
        kind: "fanqie.chapter.finalize",
        title: args.title?.trim() || `定稿章节：${chapter}`,
        summary: "确认后推进章节为定稿状态",
        fields: [
          { label: "目标章节", value: chapter },
          { label: "基于版本", value: doc.meta.revision },
        ],
        payload: { chapter, base: doc.meta.revision },
      },
    };
  }

  const ids = args.sourceChapterIds ?? [];
  if (ids.length < 2) {
    throw new AppError("input.invalid", "chapter.merge 至少需要 2 个源章节 ID", {
      field: "sourceChapterIds",
    });
  }
  const mergeTitle = args.chapterTitle?.trim();
  const renumberLabel =
    args.renumberSubsequent === undefined
      ? "默认（不重排）"
      : args.renumberSubsequent
        ? "是（顺延重排后续章号）"
        : "否";
  return {
    proposal: {
      id: makeId(),
      kind: "fanqie.chapter.merge",
      title: args.title?.trim() || `合并章节：${ids.join(" + ")}`,
      summary: "合并前自动备份原稿并重映射纲要与设定集",
      fields: [
        { label: "待合并章节", value: ids.join("、") },
        ...(mergeTitle ? [{ label: "合并后标题", value: mergeTitle }] : []),
        { label: "后续章节重排", value: renumberLabel },
      ],
      payload: {
        chapterIds: ids,
        ...(mergeTitle ? { title: mergeTitle } : {}),
        ...(args.renumberSubsequent !== undefined
          ? { renumberSubsequent: args.renumberSubsequent }
          : {}),
      },
    },
  };
}
