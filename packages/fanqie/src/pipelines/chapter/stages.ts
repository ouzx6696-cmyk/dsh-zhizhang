import { AppError } from "@zhizhang/core/errors";
import type { RunCtx, StageSpec } from "@zhizhang/core/pipeline";
import { parseModelJson } from "@zhizhang/core/schema";
import { stitchContinuation } from "./prepare.js";
import {
  draftCountForGrade,
  filterLocatedIssues,
  gateDraft,
  parsePlainDraft,
  routeForBranch,
} from "./rules.js";
import {
  BeatsSchema,
  ReviewResultSchema,
  RouteSelectResultSchema,
  type BeatsOutput,
  type ChapterPipelineState,
  type ChapterReq,
  type DraftOutput,
  type ReviewIssue,
  type ReviewResult,
  type RouteSelectResult,
} from "./schemas.js";

type ChapterStage<I, O> = StageSpec<I, O, ChapterReq, ChapterPipelineState>;

function getCurrentDraftFromState(ctx: RunCtx<unknown, ChapterPipelineState>): DraftOutput {
  const candidate = ctx.state.currentDraft;
  if (!candidate || !candidate.body) {
    throw new AppError("internal", "流水线状态缺少当前待审稿件");
  }
  return candidate;
}

function resolveDraftCount(ctx: RunCtx<ChapterReq, ChapterPipelineState>): number {
  return draftCountForGrade(
    ctx.request.grade ?? ctx.state.grade ?? "standard",
    ctx.request.golden === "true",
  );
}

export const beatsStage: ChapterStage<{ chapterId: string }, BeatsOutput> = {
  id: "beats",
  title: "分场节拍",
  role: "planner",
  method: { stage: "fanqie.chapter.beats" },
  input: (ctx) => ({ chapterId: ctx.request.chapterId }),
  shape: 'JSON 格式：{"scenes":[{"title":"场景名","goal":"目标","conflict":"冲突","hook":"钩子"}]}',
  format: "json",
  parse: (raw) => parseModelJson(raw, BeatsSchema, "beats"),
};

export const draftStage: ChapterStage<
  {
    chapterId: string;
    beats?: BeatsOutput;
    note?: string;
    route?: { label: string; directive: string };
  },
  DraftOutput
> = {
  id: "draft",
  title: "起稿",
  role: "writer",
  method: {
    stage: "fanqie.chapter.draft",
    vars: (ctx) => ({ pace: ctx.state.pace ?? "fast" }),
  },
  input: (ctx, branchIndex) => {
    const total = resolveDraftCount(ctx);
    const route = routeForBranch(branchIndex, total);
    return {
      chapterId: ctx.request.chapterId,
      beats: ctx.state.beats,
      note: ctx.request.note,
      ...(route ? { route: { label: route.label, directive: route.directive } } : {}),
    };
  },
  shape: "纯文本输出：首行 `# 章名`，正文段落，末尾单独一行 `<<<END>>>`。",
  format: "text",
  parse: parsePlainDraft,
  accept: (draft, ctx) => {
    const stitched = ctx.state.existingPrefix
      ? stitchContinuation(
          ctx.state.existingPrefix,
          draft,
          ctx.state.existingTitle ?? ctx.request.chapterId,
        )
      : draft;
    const report = gateDraft(stitched, {
      targetWords: ctx.state.targetWords,
      baselineWords: ctx.state.baselineWords,
      pace: ctx.state.pace,
    });
    if (!report.passed) {
      throw new AppError(
        "model.output_invalid",
        `初稿未通过基础门禁：${report.reasons.join("；")}`,
        { reasons: report.reasons },
      );
    }
    return stitched;
  },
  fanOut: {
    count: resolveDraftCount,
    allowPartial: true,
  },
};

export const selectRoutesStage: ChapterStage<
  {
    chapterId: string;
    candidates: Array<{ index: number; routeLabel: string; title: string; body: string }>;
  },
  RouteSelectResult
> = {
  id: "select-routes",
  title: "多路线盲评与差异总结",
  role: "judge",
  method: { stage: "fanqie.chapter.select" },
  input: (ctx) => {
    const passing = ctx.state.passingDrafts ?? [];
    if (passing.length < 2) {
      throw new AppError("internal", "缺少可供比较的多路线候选稿");
    }
    return {
      chapterId: ctx.request.chapterId,
      candidates: passing.map((item, idx) => ({
        index: idx,
        routeLabel: item.routeLabel,
        title: item.draft.title,
        body: item.draft.body,
      })),
    };
  },
  shape:
    'JSON 格式：{"bestIndex":0,"summaries":["方案0的一句话特点与差异","方案1的一句话特点与差异"],"reason":"推荐首选理由"}',
  format: "json",
  parse: (raw) => parseModelJson(raw, RouteSelectResultSchema, "select-routes"),
};

export function makeReviewStage<Req extends { chapterId: string } = ChapterReq>(
  round: number,
): StageSpec<
  { chapterId: string; round: number; title: string; body: string; mechanicalHints?: string },
  ReviewResult,
  Req,
  ChapterPipelineState
> {
  return {
    id: round === 1 ? "review" : `review-r${round}`,
    title: round === 1 ? "连续性与读者审读" : `复审（第 ${round} 轮）`,
    role: "editor",
    method: {
      stage: "fanqie.chapter.review",
      vars: (ctx) => ({ pace: ctx.state.pace ?? "fast" }),
    },
    input: (ctx) => {
      const draft = getCurrentDraftFromState(ctx);
      return {
        chapterId: ctx.request.chapterId,
        round,
        title: draft.title,
        body: draft.body,
        ...(ctx.state.mechanicalHints ? { mechanicalHints: ctx.state.mechanicalHints } : {}),
      };
    },
    shape:
      'JSON 格式：{"verdict":"pass|revise|reject","issues":[{"kind":"continuity|reader","quote":"原文精确引文（遗漏型可留空并设omission:true）","omission":false,"issue":"问题","fix":"修改建议"}],"summary":"审读总结"}',
    format: "json",
    parse: (raw) => parseModelJson(raw, ReviewResultSchema, "review"),
    accept: (o, ctx) => {
      const draft = getCurrentDraftFromState(ctx);
      const filtered = filterLocatedIssues(o.issues, draft.body);
      return {
        value: { ...o, issues: filtered.value },
        notes: filtered.notes,
      };
    },
  };
}

export function makeReviseStage<Req extends { chapterId: string; note?: string } = ChapterReq>(
  round: number,
): StageSpec<
  { chapterId: string; round: number; draft: DraftOutput; issues: ReviewIssue[]; note?: string },
  DraftOutput,
  Req,
  ChapterPipelineState
> {
  return {
    id: round === 1 ? "revise" : `revise-r${round}`,
    title: `按回报精准修稿（第 ${round} 轮）`,
    role: "writer",
    method: { stage: "fanqie.chapter.revise" },
    input: (ctx) => {
      const draft = getCurrentDraftFromState(ctx);
      const issues = ctx.state.pendingIssues ?? [];
      return {
        chapterId: ctx.request.chapterId,
        round,
        draft,
        issues,
        note: ctx.request.note,
      };
    },
    shape: "纯文本输出：首行 `# 章名`，修改后的完整正文段落，末尾单独一行 `<<<END>>>`。",
    format: "text",
    parse: parsePlainDraft,
  };
}
