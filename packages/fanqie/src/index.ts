import type { ModeModule, PipelineDefinition } from "@zhizhang/core/pipeline";
import { bookPipeline } from "./pipelines/book/index.js";
import { chapterPipeline } from "./pipelines/chapter/index.js";
import { previewChapterContext, type ContextPreviewResult } from "./pipelines/chapter/prepare.js";
import type { WritingBrief } from "./pipelines/chapter/schemas.js";
import {
  auditTechniqueCards,
  dissectPipeline,
  scanSourceChapters,
  stratifiedSampleSource,
  verifyQuoteAgainstSource,
} from "./pipelines/dissect/index.js";
import { healthPipeline } from "./pipelines/health/index.js";
import { ledgerPipeline } from "./pipelines/ledger/index.js";
import { mergeChapterOutlines, outlinePipeline } from "./pipelines/outline/index.js";
import { reviewPipeline } from "./pipelines/review/index.js";
import { revisePipeline } from "./pipelines/revise/index.js";
import { fanqieAssistantTools } from "./tools/assistant.js";
import { getWork } from "./commands/work.js";

const FANQIE_ASSISTANT_RULES = [
  "当前模式：番茄长篇。连续性的唯一真源是设定集；判断人物状态、伏笔、知情关系时先查设定集视图（fanqie_bible_view / fanqie_bible_audit / fanqie_trace_entity）。",
  '全书立项/分卷/章纲用 fanqie_start_book；写新章用 fanqie_start_chapter（默认单轨快写；关键章传 golden: "true" 生成 2–3 套差异化路线；附带 brief.agreedBeats 可直奔起稿）；改已有章节用 fanqie_start_revise；独立审读用 fanqie_start_review；定稿后抽取账本增量用 fanqie_start_ledger；全书体检用 fanqie_start_health。',
  "结构化交接与界面协同：敲定节拍/保底句后写入 fanqie_start_chapter 的 brief 或调用 fanqie_prefill_brief 预填任务单；局部小改可用 fanqie_suggest_patch 弹出片段改写建议条；查看对照用 fanqie_open_compare。",
  "查写作方法用 fanqie_read_method（支持简称 draft/review/revise/beats/concept/structure/outline/ledger/health）；对比候选稿变化用 fanqie_diff_candidate；透视章节上下文预算用 fanqie_preview_context；查参考卡与个人风格偏好用 fanqie_list_library_cards、fanqie_search_techniques 与 fanqie_read_learning。",
  "替作者填表时优先用提案工具：新增/更新人物、物品、势力、规则、伏笔或状态用 fanqie_propose_bible；新增/修改章纲用 fanqie_propose_outline；新建章节用 fanqie_propose_chapter；调整作品目标字数/档位/标签用 fanqie_propose_work_settings。信息不足时先用 1–2 个简短问题向作者确认，信息齐备后直接生成提案卡。",
  "定稿与采纳候选只能由作者在界面上完成。",
] as const;

export * from "./domain/index.js";
export * from "./bible/index.js";
export * from "./context/index.js";
export * from "./learning/index.js";
export * from "./storage/index.js";
export * from "./view/index.js";
export * as commands from "./commands/index.js";
export type {
  CandidateView,
  ExportPreflightIssue,
  ExportPreflightReport,
  LibrarySourceMeta,
  LibrarySourceSummary,
  MergeChaptersInput,
  MergeChaptersResult,
  PreviewLegacyWorkResult,
  StaleDownstreamCandidate,
  WorkSummary,
} from "./commands/index.js";

export {
  auditTechniqueCards,
  bookPipeline,
  chapterPipeline,
  dissectPipeline,
  healthPipeline,
  ledgerPipeline,
  mergeChapterOutlines,
  outlinePipeline,
  previewChapterContext,
  reviewPipeline,
  revisePipeline,
  scanSourceChapters,
  stratifiedSampleSource,
  verifyQuoteAgainstSource,
  type ContextPreviewResult,
  type WritingBrief,
};

function widen<Req, Res, S extends Record<string, unknown>>(
  pipeline: PipelineDefinition<Req, Res, S>,
): PipelineDefinition<unknown, unknown> {
  return pipeline as PipelineDefinition<unknown, unknown>;
}

export const fanqieModule: ModeModule<"fanqie"> = {
  mode: "fanqie",
  pipelines: {
    "fanqie.book": widen(bookPipeline),
    "fanqie.outline": widen(outlinePipeline),
    "fanqie.chapter": widen(chapterPipeline),
    "fanqie.review": widen(reviewPipeline),
    "fanqie.revise": widen(revisePipeline),
    "fanqie.ledger": widen(ledgerPipeline),
    "fanqie.health": widen(healthPipeline),
    "library.dissect": widen(dissectPipeline),
  },
  tools: (role, target) => fanqieAssistantTools(role, target),
  profiles: {
    mode: "fanqie",
    defaultId: "default",
  },
  assistantPromptRules: FANQIE_ASSISTANT_RULES,
  async resolveProfileId(target) {
    const meta = await getWork(target.path).catch(() => undefined);
    return meta?.profile;
  },
};
