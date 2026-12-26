/**
 * 番茄长篇暂存沙箱工具（3 个）：
 * - draft_stage：写入 candidates/<chapterId>/ 暂存候选稿，自动机械质检并点亮中栏 Diff；
 * - plan_stage：写入 plan/proposals/<id>/ 全书/卷幕/滚动章纲提案；
 * - patch_propose：逐字锚定推送原地红删绿增局部修改建议（hostOnly）。
 */
import { contextForDraft } from "./context-ticket.js";
import { randomBytes } from "node:crypto";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, desc, int, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import {
  assertWorkspaceWritable,
  defineTool,
  type ToolCtx,
  type ToolDefinition,
} from "@zhizhang/core/tool";
import { DerivedFromSchema } from "../domain/draft-schemas.js";
import { stageCandidateDraft } from "../commands/candidate-stage.js";
import { readChapter } from "../commands/chapter.js";
import { stagePlanProposal } from "../commands/plan-proposals.js";
import {
  BookCardSchema,
  BookFoundationSchema,
  BookVolumeSchema,
  ChapterOutlineSchema,
} from "../domain/plan-schemas.js";

const DraftStageArgs = obj({
  contextId: desc(opt(str({ min: 1 })), "context_build 返回的上下文 ID，多路线时必填"),
  chapterId: desc(str({ min: 1 }), "目标章节 ID，例如 ch-003"),
  title: desc(str({ min: 1, max: 120 }), "章节标题"),
  body: desc(str({ min: 50, max: 60_000 }), "完整候选正文段落（不含 # 标题行）"),
  previousSource: desc(
    opt(DerivedFromSchema),
    "原样传入 context_build 返回的 previousSource，记录沿用的上一章版本",
  ),
  routeGroup: desc(opt(str({ min: 1, max: 80 })), "多路线分组 ID（并行多路线起稿时传入）"),
  routeIndex: desc(opt(int({ min: 0, max: 5 })), "路线序号（0 起）"),
  routeLabel: desc(opt(str({ min: 1, max: 40 })), "路线标签，如 快爽强压 / 悬念暗线 / 奇招破局"),
  routeSummary: desc(opt(str({ max: 400 })), "该路线的一句话亮点总结"),
  isPrimary: desc(opt(bool), "是否为推荐首选路线"),
});

const PlanStageArgs = obj({
  proposalId: desc(opt(str({ min: 1, max: 60 })), "提案 ID，缺省自动生成"),
  summary: desc(str({ min: 1, max: 300 }), "规划提案摘要说明"),
  card: desc(opt(BookCardSchema), "可选：全书立项书卡"),
  foundation: desc(opt(BookFoundationSchema), "可选：全书创作基石"),
  volumes: desc(opt(arr(BookVolumeSchema, { max: 30 })), "可选：卷幕结构数组"),
  outlines: desc(opt(arr(ChapterOutlineSchema, { max: 100 })), "可选：章纲数组"),
});

const PatchProposeArgs = obj({
  chapterId: desc(str({ min: 1 }), "目标章节 ID"),
  quote: desc(str({ min: 1, max: 4000 }), "正文中逐字存在的精确原句片段"),
  replacement: desc(str({ max: 6000 }), "建议替换后的文本（原地 Diff，不直写磁盘）"),
  rationale: desc(str({ min: 1, max: 500 }), "修改原因与预期效果"),
});

export function fanqieStageTools(work: string): ToolDefinition[] {
  const draftStageTool = defineTool({
    name: "draft_stage",
    writesWorkspace: true,
    description:
      "将起草或修订后的章节正文写入候选暂存区（candidates/），自动运行机械质检并通知中栏开启 Diff 对照，绝不覆盖正式正文。",
    params: DraftStageArgs,
    roles: ["lead", "drafter"],
    async run(args: Infer<typeof DraftStageArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const clock = ctx.clock ?? systemClock;
      const ticket = contextForDraft(ctx, work, args.chapterId, args.contextId);

      if (ticket && args.previousSource) {
        const saved = ticket.derivedFrom;
        const sent = args.previousSource;
        if (
          !saved ||
          sent.chapterId !== saved.chapterId ||
          sent.kind !== saved.kind ||
          sent.candidateId !== saved.candidateId ||
          sent.sourceHash !== saved.sourceHash ||
          (sent.sourceRevision && sent.sourceRevision !== saved.sourceRevision)
        )
          throw new AppError("storage.conflict", "传入的上章来源与上下文不一致，请重新装包。");
      }
      const derivedFrom = ticket ? ticket.derivedFrom : args.previousSource;
      const staged = await stageCandidateDraft(
        work,
        {
          chapterId: args.chapterId,
          ...(derivedFrom ? { derivedFrom } : {}),
          ...(ticket
            ? {
                expectedTargetHash: ticket.targetHash,
                expectedPlanRevision: ticket.planRevision,
                // The proof is kept server-side and bound to the verified ticket;
                // the model never supplies or sees these hashes.
                ...(ticket.contextProof ? { contextProof: ticket.contextProof } : {}),
              }
            : {}),
          title: args.title,
          body: args.body,
          ...(args.routeGroup ? { routeGroup: args.routeGroup } : {}),
          ...(args.routeIndex !== undefined ? { routeIndex: args.routeIndex } : {}),
          ...(args.routeLabel ? { routeLabel: args.routeLabel } : {}),
          ...(args.routeSummary ? { routeSummary: args.routeSummary } : {}),
          ...(args.isPrimary !== undefined ? { isPrimary: args.isPrimary } : {}),
          ...(ctx.sessionId ? { sourceConversationId: ctx.sessionId } : {}),
        },
        ctx.lock,
        clock,
      );
      ctx.host?.stageArtifact({
        kind: "candidate",
        id: staged.candidateId,
        chapterId: staged.chapterId,
        title: staged.title,
        summary: `${staged.wordCount} 字 · ${staged.gate.passed ? "机械质检通过" : `待修 ${staged.gate.reasons.length} 项`}`,
        ...(args.routeGroup ? { routeGroup: args.routeGroup } : {}),
        ...(args.routeLabel ? { routeLabel: args.routeLabel } : {}),
      });
      ctx.host?.notifyWorkspaceChanged("chapter");
      return {
        candidateId: staged.candidateId,
        chapterId: staged.chapterId,
        title: staged.title,
        wordCount: staged.wordCount,
        gate: staged.gate,
      };
    },
  });

  const planStageTool = defineTool({
    name: "plan_stage",
    writesWorkspace: true,
    description:
      "将全书立项书卡、创作基石、卷幕结构或批量滚动章纲暂存到 plan/proposals/，不直接覆盖正式规划；后续请配合 propose_mutation(kind: 'plan.promote') 供作者确认晋升。",
    params: PlanStageArgs,
    roles: ["lead", "planner"],
    async run(args: Infer<typeof PlanStageArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      const clock = ctx.clock ?? systemClock;
      const proposalId =
        args.proposalId?.trim() ||
        `plan-${clock.now().toString(36)}-${randomBytes(2).toString("hex")}`;
      const staged = await stagePlanProposal(
        work,
        {
          proposalId,
          ...(args.card ? { card: args.card } : {}),
          ...(args.foundation ? { foundation: args.foundation } : {}),
          ...(args.volumes ? { volumes: args.volumes } : {}),
          ...(args.outlines ? { outlines: args.outlines } : {}),
        },
        ctx.lock,
      );
      ctx.host?.stageArtifact({
        kind: "plan",
        id: staged.proposalId,
        title: `规划提案：${args.summary.slice(0, 40)}`,
        summary: `已暂存 ${staged.files.join(" / ")}`,
      });
      return {
        proposalId: staged.proposalId,
        files: staged.files,
        summary: args.summary,
        revision: staged.revision,
        baseRevision: staged.baseRevision,
      };
    },
  });

  const patchProposeTool = defineTool({
    name: "patch_propose",
    description:
      "针对章节正文中逐字定位的一处片段提出局部改写建议并推送原地红删绿增 Diff 条，绝不直接写入磁盘。",
    params: PatchProposeArgs,
    roles: ["lead"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof PatchProposeArgs>, ctx: ToolCtx) {
      if (!ctx.host) throw new AppError("gate.denied", "当前会话不支持推送局部改写建议");
      const doc = await readChapter(work, args.chapterId);
      const normBody = normalizeQuoteWhitespace(doc.body);
      const located = doc.body.includes(args.quote) || hasNormalizedQuote(normBody, args.quote);
      if (!located) {
        throw new AppError(
          "input.not_found",
          "无法在章节正文中定位所引原句，请先调用 chapter_read 读取原文并逐字引用",
          { chapterId: args.chapterId },
        );
      }
      ctx.host.suggestPatch({
        chapterId: args.chapterId,
        quote: args.quote,
        replacement: args.replacement,
        rationale: args.rationale,
      });
      return { suggested: true, chapterId: args.chapterId };
    },
  });

  return [draftStageTool, planStageTool, patchProposeTool].map((t): ToolDefinition => t);
}
