import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  resolveResourcePath,
  readJson,
  readTextIfExists,
  sha256,
} from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { estimateTokensRaw } from "@zhizhang/core/model";
import type { ContextPacket, DeliveryReceipt, PipelineDefinition } from "@zhizhang/core/pipeline";
import { buildDeliveryMarker, isAlreadyDelivered } from "@zhizhang/core/pipeline";
import { arr, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { createBibleStore } from "../../bible/store.js";
import { parseChapterMarkdown, countChineseWords } from "../../domain/chapter.js";
import { formatInspectHintsForReview, inspectChapterText } from "../../domain/inspect.js";
import type { BookPace } from "../../domain/pace.js";
import { MAX_EDITOR_REJECTIONS } from "../../domain/status.js";
import { WorkMetaSchema } from "../../storage/work.js";
import {
  gateDraft,
  makeReviewStage,
  makeReviseStage,
  type DraftOutput,
  type GateReport,
  type ReviewIssue,
  type ReviewResult,
} from "../chapter/index.js";
import { buildContinuityContextPacket } from "../chapter/review-context.js";

const IssueInputSchema = obj({
  kind: lit("continuity", "reader"),
  quote: str(),
  issue: str({ min: 1 }),
  fix: str({ min: 1 }),
});

export type ReviseMode = "revise" | "deai" | "polish";

export const RevisePipelineReq = obj({
  chapterId: str({ min: 1 }),
  mode: opt(lit("revise", "deai", "polish")),
  issues: opt(arr(IssueInputSchema, { max: 50 })),
  note: opt(str()),
});

export type ReviseReq = Infer<typeof RevisePipelineReq>;

export interface StandaloneReviseResult {
  chapterId: string;
  mode: ReviseMode;
  title: string;
  body: string;
  gate: GateReport;
  review: ReviewResult;
  editorPass: boolean;
  editorRejections: number;
}

const MODE_DIRECTIVES: Record<
  Exclude<ReviseMode, "revise">,
  { text: string; issue: ReviewIssue }
> = {
  deai: {
    text: "【专项模式：去 AI 腔精修】\n聚焦消除一阶与二阶 AI 腔（翻译腔、书面腔、情绪复述、工整排比、安全结句），不改动任何已锁定的事实、人名、地名、时间线、设定数值与剧情主干。",
    issue: {
      kind: "reader",
      quote: "",
      issue: "存在一阶或二阶 AI 腔痕迹",
      fix: "按去 AI 腔清单逐句改写为自然口语与动作细节，严格保持剧情推进与设定事实不变",
    },
  },
  polish: {
    text: "【专项模式：轻润色精修】\n仅做句式流畅度、对话口语化与移动端段落呼吸感微调，严格保持原有情节推进、设定事实、人物口吻与章末钩子不变。",
    issue: {
      kind: "reader",
      quote: "",
      issue: "需做句子流畅度与移动端段落呼吸感轻润色",
      fix: "压缩冗长修饰语、拆分超长段、增强对白自然感，不改任何情节与设定事实",
    },
  },
};

export const revisePipeline: PipelineDefinition<
  ReviseReq,
  StandaloneReviseResult,
  Record<string, unknown> & {
    pace?: BookPace;
    mechanicalHints?: string;
    currentDraft?: { title: string; body: string };
    pendingIssues?: ReviewIssue[];
  }
> = {
  kind: "fanqie.revise",
  request: RevisePipelineReq,
  async context(target, req, env) {
    const clock = env?.clock ?? systemClock;
    return {
      runId: `revise-${clock.now()}`,
      target,
      request: req,
      state: {},
      clock,
      lock: env?.lock,
      contextTokens: env?.contextTokens,
      profileId: env?.profileId,
      profile: env?.profile,
      profileRoots: env?.profileRoots,
    };
  },
  async run(runner, ctx) {
    const req = ctx.request;
    const mode: ReviseMode = req.mode ?? "revise";
    const specialist = mode === "revise" ? undefined : MODE_DIRECTIVES[mode];
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleStore = createBibleStore(lock, clock);
    const prepared = await runner.local("prepare", async () => {
      const workMeta = await readJson(
        path.join(ctx.target.path, "work.json"),
        WorkMetaSchema,
      ).catch(() => undefined);
      const chapterPath = resolveResourcePath(ctx.target.path, "chapters", `${req.chapterId}.md`);
      const raw = await readTextIfExists(chapterPath);
      if (!raw) {
        throw new AppError("input.not_found", `未找到章节文件：${req.chapterId}`, {
          chapterId: req.chapterId,
        });
      }
      const doc = parseChapterMarkdown(raw);
      const title = doc.meta.title || req.chapterId;
      if (mode === "revise" && !(req.issues && req.issues.length > 0) && !req.note?.trim()) {
        throw new AppError(
          "input.invalid",
          "普通修稿模式（revise）必须提供问题清单 issues 或作者批注 note",
        );
      }
      const extraSuffix: ContextPacket["suffix"] = specialist
        ? [
            {
              id: `revise-mode-${mode}`,
              layer: 0,
              text: specialist.text,
              required: true,
              tokens: estimateTokensRaw(specialist.text),
              reason: mode === "deai" ? "去 AI 腔专项指令" : "轻润色专项指令",
              source: { kind: "author", ref: `mode:${mode}` },
            },
          ]
        : [];
      const continuity = await buildContinuityContextPacket({
        workPath: ctx.target.path,
        chapterId: req.chapterId,
        title,
        body: doc.body,
        outline: doc.meta.outline,
        note: req.note,
        extraSuffix,
        contextTokens: ctx.contextTokens,
        bibleStore,
      });
      return {
        draft: { title, body: doc.body },
        origWords: countChineseWords(doc.body),
        targetWords: workMeta?.settings.targetWords ?? 3000,
        pace: continuity.pace,
        packet: continuity.packet,
      };
    });

    let current: DraftOutput = prepared.draft;
    let currentGate: GateReport | undefined;
    let pendingIssues: ReviewIssue[] =
      req.issues && req.issues.length > 0 ? req.issues : specialist ? [specialist.issue] : [];
    let latestReview: ReviewResult = {
      verdict: "revise",
      issues: pendingIssues,
      summary: "待修稿复审",
    };
    let editorPass = false;
    let editorRejections = 0;

    ctx.state.currentDraft = current;
    ctx.state.pace = prepared.pace;
    const packet = prepared.packet;

    const maxRounds = specialist ? 1 : MAX_EDITOR_REJECTIONS;
    for (let round = 1; round <= maxRounds; round++) {
      ctx.state.pendingIssues = pendingIssues;
      const revised = await runner.stage(makeReviseStage(round), packet);
      const revisedGate = await runner.local(`gate-revise-${round}`, async () =>
        gateDraft(revised, { targetWords: prepared.targetWords, pace: prepared.pace }),
      );
      if (!revisedGate.passed) {
        throw new AppError(
          "model.output_invalid",
          `修稿第 ${round} 轮未通过门禁：${revisedGate.reasons.join("；")}`,
          { reasons: revisedGate.reasons },
        );
      }
      if (prepared.origWords >= 400) {
        const minRetain = Math.floor(prepared.origWords * (specialist ? 0.8 : 0.7));
        if (revisedGate.wordCount < minRetain) {
          throw new AppError(
            "model.output_invalid",
            `修稿第 ${round} 轮出现大幅缩水回归（${revisedGate.wordCount} < ${minRetain} 字），已拒绝采纳`,
            { origWords: prepared.origWords, wordCount: revisedGate.wordCount, minRetain },
          );
        }
      }
      current = revised;
      currentGate = revisedGate;
      ctx.state.currentDraft = current;
      ctx.state.mechanicalHints = formatInspectHintsForReview(
        inspectChapterText(current.body, { pace: prepared.pace }),
      );

      if (specialist) {
        editorPass = false;
        latestReview = {
          verdict: "revise",
          issues: [],
          summary:
            mode === "deai"
              ? "去 AI 腔专项精修完成（已通过基础门禁，未经过编辑审读，待作者对照裁决）"
              : "轻润色专项精修完成（已通过基础门禁，未经过编辑审读，待作者对照裁决）",
        };
        break;
      }

      latestReview = await runner.stage(makeReviewStage(round), packet);
      if (latestReview.verdict === "pass" && latestReview.issues.length === 0) {
        editorPass = true;
        break;
      }
      editorRejections = round;
      pendingIssues = latestReview.issues;
    }

    if (!currentGate) {
      throw new AppError("internal", "修稿流水线未执行有效修订轮次");
    }
    return {
      chapterId: req.chapterId,
      mode,
      title: current.title,
      body: current.body,
      gate: currentGate,
      review: latestReview,
      editorPass,
      editorRejections,
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const outDir = resolveResourcePath(ctx.target.path, "candidates", res.chapterId);
    const marker = path.join(outDir, `${ctx.runId}.marker.json`);
    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(res.body),
        summary: "已幂等交付修稿候选",
      };
    }
    const candFile = path.join(outDir, `${ctx.runId}.md`);
    await atomicWrite(candFile, `# ${res.title}\n\n${res.body}`);
    const reviewPerformed = res.mode === "revise";
    await atomicWrite(
      path.join(outDir, `${ctx.runId}.meta.json`),
      JSON.stringify(
        {
          mode: res.mode,
          reviewPerformed,
          bodyHash: sha256(res.body),
          editorPass: res.editorPass,
          editorRejections: res.editorRejections,
          review: res.review,
        },
        null,
        2,
      ),
    );
    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, res.body));
    const modeLabel =
      res.mode === "deai" ? "去 AI 腔精修" : res.mode === "polish" ? "轻润色精修" : "修稿";
    const statusLabel = !reviewPerformed
      ? "专项精修完成（未经编辑审读，待作者裁决）"
      : res.editorPass
        ? "复审通过"
        : `打回 ${res.editorRejections} 轮待作者裁决`;
    return {
      runId: ctx.runId,
      deliveredPaths: [candFile],
      contentHash: sha256(res.body),
      summary: `${modeLabel}完成「${res.title}」（${res.gate.wordCount} 字，${statusLabel}）`,
    };
  },
  async recover(record, ctx) {
    const req = ctx.request;
    const marker = resolveResourcePath(
      ctx.target.path,
      "candidates",
      req.chapterId,
      `${record.id}.marker.json`,
    );
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
};
