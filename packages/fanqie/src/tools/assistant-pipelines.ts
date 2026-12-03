/**
 * 番茄写作助手的流水线发起与界面导航工具：
 * 仅允许发起流水线（产物交付候选稿）或打开对照视图，严禁直接写正文或设定集。
 */
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import {
  assertWorkspaceWritable,
  defineTool,
  type ToolCtx,
  type ToolDefinition,
} from "@zhizhang/core/tool";
import { readCandidate } from "../commands/candidate.js";
import { WritingBriefSchema } from "../pipelines/chapter/schemas.js";
import { WORK_SCALES } from "../storage/work.js";

function requireHost(ctx: ToolCtx) {
  if (!ctx.host) {
    throw new AppError("gate.denied", "当前会话不能发起流水线");
  }
  return ctx.host;
}

const StartBookArgs = obj({
  title: desc(str({ min: 1 }), "书名"),
  premise: desc(str({ min: 1 }), "一句话梗概、核心冲突与卖点"),
  genre: desc(opt(str({ max: 120 })), "题材方向，可省略"),
  grade: desc(opt(lit("economy", "standard", "premium")), "写作档位"),
  scale: desc(opt(lit(...WORK_SCALES)), "作品体量：short(短篇3-10万)/medium(中篇)/long(长篇)"),
  outlineCount: desc(opt(int({ min: 1, max: 100 })), "生成前序章纲数量，默认 10"),
});
const StartOutlineArgs = obj({
  volume: desc(int({ min: 1 }), "目标卷序号（从 1 开始）"),
  actId: desc(opt(str({ min: 1, max: 60 })), "可选目标幕 id，例如 v1-a2"),
  startChapter: desc(opt(int({ min: 1 })), "起始章序号，缺省自动从该幕未规划处顺延"),
  count: desc(opt(int({ min: 1, max: 30 })), "生成章纲数量，默认 8–10 章"),
  note: desc(opt(str({ max: 2000 })), "本轮滚动章纲补充要求"),
});
const StartChapterArgs = obj({
  chapterId: desc(str({ min: 1 }), "要写的章节 id"),
  note: desc(opt(str({ max: 2000 })), "作者的写作要求"),
  grade: desc(opt(lit("economy", "standard", "premium")), "写作档位"),
  golden: desc(opt(lit("true", "false")), "是否关键章多路线（true 生成 2–3 套差异化方案）"),
  continueFromExisting: desc(opt(bool), "基于本章已有正文从断点续写后半段"),
  previousCandidateId: desc(opt(str({ min: 1 })), "指定上一章某份候选稿作为续写上下文"),
  brief: desc(
    opt(WritingBriefSchema),
    "结构化写作任务单（目标/确认节拍/必须保留句/规避项/参考卡）",
  ),
});
const StartReviewArgs = obj({
  chapterId: desc(str({ min: 1 }), "章节 id"),
  note: desc(opt(str({ max: 2000 })), "审读侧重点"),
});
const StartReviseArgs = obj({
  chapterId: desc(str({ min: 1 }), "章节 id"),
  mode: desc(
    opt(lit("revise", "deai", "polish")),
    "修稿模式：revise(问题修订) / deai(去AI腔) / polish(轻润色)",
  ),
  note: desc(opt(str({ max: 2000 })), "修改要求（deai/polish 模式可省略）"),
  issues: opt(
    arr(
      obj({
        kind: lit("continuity", "reader"),
        quote: str(),
        issue: str({ min: 1 }),
        fix: str({ min: 1 }),
      }),
      { max: 20 },
    ),
  ),
});
const StartHealthArgs = obj({ upToChapter: desc(int({ min: 1 }), "体检截至的章序号") });
const StartLedgerArgs = obj({
  chapterId: desc(str({ min: 1 }), "需要抽取账本增量的已定稿章节 id"),
});
const OpenCompareArgs = obj({
  chapterId: desc(str({ min: 1 }), "章节 id"),
  candidateId: desc(str({ min: 1 }), "候选 id"),
});

export function fanqiePipelineTools(work: string): ToolDefinition[] {
  const startBookTool = defineTool({
    name: "fanqie_start_book",
    description: "发起全书立项与规划流水线（生成书卡、基石、分卷结构与前序章纲提案，待作者采纳）。",
    params: StartBookArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartBookArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      return requireHost(ctx).startPipeline("fanqie.book", {
        title: args.title,
        premise: args.premise,
        ...(args.genre ? { genre: args.genre } : {}),
        ...(args.grade ? { grade: args.grade } : {}),
        ...(args.scale ? { scale: args.scale } : {}),
        ...(args.outlineCount !== undefined ? { outlineCount: args.outlineCount } : {}),
      });
    },
  });

  const startOutlineTool = defineTool({
    name: "fanqie_start_outline",
    description: "按指定卷/幕发起滚动章纲生成流水线（提案经作者确认后合并入 plan/outline.json）。",
    params: StartOutlineArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartOutlineArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      return requireHost(ctx).startPipeline("fanqie.outline", {
        volume: args.volume,
        ...(args.actId ? { actId: args.actId } : {}),
        ...(args.startChapter !== undefined ? { startChapter: args.startChapter } : {}),
        ...(args.count !== undefined ? { count: args.count } : {}),
        ...(args.note ? { note: args.note } : {}),
      });
    },
  });

  const startChapterTool = defineTool({
    name: "fanqie_start_chapter",
    description:
      "发起章节流水线（支持全新起稿、关键章多路线或半章断点续写），结果交付为候选稿，不改正文。",
    params: StartChapterArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartChapterArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const request = {
        chapterId: args.chapterId,
        ...(args.note ? { note: args.note } : {}),
        ...(args.grade ? { grade: args.grade } : {}),
        ...(args.golden ? { golden: args.golden } : {}),
        ...(args.continueFromExisting ? { continueFromExisting: true } : {}),
        ...(args.previousCandidateId ? { previousCandidateId: args.previousCandidateId } : {}),
        ...(args.brief ? { brief: args.brief } : {}),
      };
      return requireHost(ctx).startPipeline("fanqie.chapter", request);
    },
  });

  const startReviewTool = defineTool({
    name: "fanqie_start_review",
    description: "派独立编辑审读指定章节（发起审读流水线），审读报告交付到候选目录。",
    params: StartReviewArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartReviewArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      return requireHost(ctx).startPipeline("fanqie.review", {
        chapterId: args.chapterId,
        ...(args.note ? { note: args.note } : {}),
      });
    },
  });

  const startReviseTool = defineTool({
    name: "fanqie_start_revise",
    description: "发起定向修订、去 AI 腔或轻润色流水线；结果交付为候选稿，由作者对照采纳。",
    params: StartReviseArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartReviseArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const mode = args.mode ?? "revise";
      if (mode === "revise" && !args.note?.trim() && !(args.issues && args.issues.length > 0)) {
        throw new AppError("input.invalid", "问题修订模式需提供修改要求或问题列表", {
          field: "note",
        });
      }
      return requireHost(ctx).startPipeline("fanqie.revise", {
        chapterId: args.chapterId,
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.note ? { note: args.note } : {}),
        ...(args.issues ? { issues: args.issues } : {}),
      });
    },
  });

  const startHealthTool = defineTool({
    name: "fanqie_start_health",
    description: "发起全书体检流水线（截至第 N 章），报告写入 plan/health。",
    params: StartHealthArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartHealthArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      return requireHost(ctx).startPipeline("fanqie.health", { upToChapter: args.upToChapter });
    },
  });

  const startLedgerTool = defineTool({
    name: "fanqie_start_ledger",
    description: "发起定稿记账流水线（从已定稿章节抽取设定集增量待决条目，由作者逐条确认）。",
    params: StartLedgerArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartLedgerArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      return requireHost(ctx).startPipeline("fanqie.ledger", { chapterId: args.chapterId });
    },
  });

  const openCompareTool = defineTool({
    name: "fanqie_open_compare",
    description: "在中栏打开正文与候选稿的对照视图，供作者决定是否采纳。",
    params: OpenCompareArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof OpenCompareArgs>, ctx: ToolCtx) {
      await readCandidate(work, args.chapterId, args.candidateId);
      requireHost(ctx).navigate({
        chapter: args.chapterId,
        candidate: args.candidateId,
        source: "split",
      });
      return { opened: true };
    },
  });

  const tools = [
    startBookTool,
    startOutlineTool,
    startChapterTool,
    startReviewTool,
    startReviseTool,
    startHealthTool,
    startLedgerTool,
    openCompareTool,
  ];
  return tools.map((tool): ToolDefinition => tool);
}
