import { AppError } from "@zhizhang/core/errors";
import type { StageSpec } from "@zhizhang/core/pipeline";
import { parseModelJson } from "@zhizhang/core/schema";
import {
  BookConceptSchema,
  BookOutlineSchema,
  BookStructureSchema,
  type BookCardOutput,
  type BookConceptOutput,
  type BookFoundationOutput,
  type BookOutlineOutput,
  type BookPipelineState,
  type BookReq,
  type BookStructureOutput,
} from "./schemas.js";

type BookStage<I, O> = StageSpec<I, O, BookReq, BookPipelineState>;

export const conceptStage: BookStage<BookReq, BookConceptOutput> = {
  id: "concept",
  title: "书卡与基石",
  role: "planner",
  method: { stage: "fanqie.book.concept" },
  input: (ctx) => ctx.request,
  shape:
    'JSON 格式：{"card":{"title":"书名","genre":"题材","pace":"fast|steady|slow|layered","readerPromise":"读者承诺","hook":"核心看点","sellingPoints":["卖点"],"targetAudience":"目标读者"},"foundation":{"protagonist":{"name":"主角名","goal":"目标","flaw":"弱点","goldenFinger":"金手指"},"antagonist":{"name":"核心对手","motivation":"对手诉求","response":"常规反制方式"},"worldview":"世界观","powerSystem":"升级体系","coreConflict":"主线冲突","locks":["不可突破的硬约束"]}}',
  format: "json",
  parse: (raw) => parseModelJson(raw, BookConceptSchema, "book.concept"),
};

export const structureStage: BookStage<
  {
    req: BookReq;
    scale: "short" | "medium" | "long";
    card: BookCardOutput;
    foundation: BookFoundationOutput;
  },
  BookStructureOutput
> = {
  id: "structure",
  title: "分卷结构",
  role: "planner",
  method: { stage: "fanqie.book.structure" },
  input: (ctx) => {
    if (!ctx.state.card || !ctx.state.foundation) {
      throw new AppError("internal", "全书立项状态缺少书卡或基石");
    }
    return {
      req: ctx.request,
      scale: ctx.state.scale ?? ctx.request.scale ?? "long",
      card: ctx.state.card,
      foundation: ctx.state.foundation,
    };
  },
  shape:
    'JSON 格式：{"volumes":[{"volume":1,"title":"卷名","summary":"卷梗概","startChapter":1,"endChapter":25,"entryCondition":"上卷引出的本卷入口条件","exitGoal":"本卷收束目标","acts":[{"id":"v1-a1","title":"幕名","startChapter":1,"endChapter":8,"goal":"本幕推进目标","escalation":"条件变化或升级","climax":"本幕小高潮"}]}]}；请严格按输入 scale 体量规划分卷与总章程（short：单卷 2-4 幕约 15-35 章直接收束；medium：1-2 卷；long：多卷长线起盘）。',
  format: "json",
  parse: (raw) => parseModelJson(raw, BookStructureSchema, "book.structure"),
};

export const outlineStage: BookStage<
  {
    req: BookReq;
    scale: "short" | "medium" | "long";
    card: BookCardOutput;
    foundation: BookFoundationOutput;
    structure: BookStructureOutput;
    outlineCount: number;
  },
  BookOutlineOutput
> = {
  id: "outline",
  title: "前序章纲",
  role: "planner",
  method: { stage: "fanqie.book.outline" },
  input: (ctx) => {
    if (!ctx.state.card || !ctx.state.foundation || !ctx.state.structure) {
      throw new AppError("internal", "全书立项状态缺少前置规划产物");
    }
    const scale = ctx.state.scale ?? ctx.request.scale ?? "long";
    return {
      req: ctx.request,
      scale,
      card: ctx.state.card,
      foundation: ctx.state.foundation,
      structure: ctx.state.structure,
      outlineCount: ctx.request.outlineCount ?? (scale === "short" ? 5 : 10),
    };
  },
  shape:
    'JSON 格式：{"chapters":[{"position":1,"volume":1,"actId":"v1-a1","title":"章名","synopsis":"梗概","conflict":"冲突","hook":"章末钩子","emotionBeat":"情绪节拍","involvedEntities":["出场人物或物件"],"payoffThreads":["本章推进或回收的伏笔"]}]}',
  format: "json",
  parse: (raw) => parseModelJson(raw, BookOutlineSchema, "book.outline"),
};
