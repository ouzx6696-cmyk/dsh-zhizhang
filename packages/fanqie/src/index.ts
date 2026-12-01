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
};
