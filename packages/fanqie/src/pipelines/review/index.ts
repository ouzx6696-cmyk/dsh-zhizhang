import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, resolveResourcePath, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import type { DeliveryReceipt, PipelineDefinition } from "@zhizhang/core/pipeline";
import { buildDeliveryMarker, isAlreadyDelivered } from "@zhizhang/core/pipeline";
import { obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { createBibleStore } from "../../bible/store.js";
import { reviewChapter } from "../../commands/chapter.js";
import { parseChapterMarkdown } from "../../domain/chapter.js";
import { formatInspectHintsForReview, inspectChapterText } from "../../domain/inspect.js";
import { makeReviewStage, type ReviewIssue, type ReviewResult } from "../chapter/index.js";
import { buildContinuityContextPacket } from "../chapter/review-context.js";

export const ReviewPipelineReq = obj({
  chapterId: str({ min: 1 }),
  note: opt(str()),
});

export type ReviewReq = Infer<typeof ReviewPipelineReq>;

export interface StandaloneReviewResult {
  chapterId: string;
  title: string;
  continuityIssues: ReviewIssue[];
  review: ReviewResult;
}

export const reviewPipeline: PipelineDefinition<ReviewReq, StandaloneReviewResult> = {
  kind: "fanqie.review",
  request: ReviewPipelineReq,
  async context(target, req, env) {
    const clock = env?.clock ?? systemClock;
    return {
      runId: `review-${clock.now()}`,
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
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleStore = createBibleStore(lock, clock);
    const prepared = await runner.local("prepare", async () => {
      const chapterPath = resolveResourcePath(ctx.target.path, "chapters", `${req.chapterId}.md`);
      const raw = await readTextIfExists(chapterPath);
      if (!raw) {
        throw new AppError("input.not_found", `未找到章节文件：${req.chapterId}`, {
          chapterId: req.chapterId,
        });
      }
      const doc = parseChapterMarkdown(raw);
      const title = doc.meta.title || req.chapterId;
      const continuity = await buildContinuityContextPacket({
        workPath: ctx.target.path,
        chapterId: req.chapterId,
        title,
        body: doc.body,
        outline: doc.meta.outline,
        note: req.note,
        contextTokens: ctx.contextTokens,
        bibleStore,
      });
      return {
        title,
        body: doc.body,
        revision: doc.meta.revision,
        pace: continuity.pace,
        packet: continuity.packet,
      };
    });

    ctx.state.currentDraft = { title: prepared.title, body: prepared.body };
    ctx.state.pace = prepared.pace;
    ctx.state.mechanicalHints = formatInspectHintsForReview(
      inspectChapterText(prepared.body, { pace: prepared.pace }),
    );

    const review = await runner.stage(makeReviewStage(1), prepared.packet);
    const continuityIssues = review.issues.filter((i) => i.kind === "continuity");

    return {
      chapterId: req.chapterId,
      title: prepared.title,
      continuityIssues,
      review,
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const outDir = resolveResourcePath(ctx.target.path, "candidates", res.chapterId);
    const marker = path.join(outDir, `${ctx.runId}.marker.json`);
    const payload = JSON.stringify(res, null, 2);
    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(payload),
        summary: "已幂等交付审读报告",
      };
    }
    const reportPath = path.join(outDir, `${ctx.runId}.review.json`);
    await atomicWrite(reportPath, payload);
    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, payload));
    const readerCount = res.review.issues.length - res.continuityIssues.length;
    return {
      runId: ctx.runId,
      deliveredPaths: [reportPath],
      contentHash: sha256(payload),
      summary: `审读完成（${res.review.verdict}），发现连续性问题 ${res.continuityIssues.length} 项、阅读问题 ${readerCount} 项`,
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
  async apply(_record, choice, ctx) {
    if (choice === "reject") return;
    const req = ReviewPipelineReq(ctx.request);
    const prepared = obj({ revision: str() }, { strict: false })(ctx.state.prepare);
    const review = makeReviewStage(1).parse(JSON.stringify(ctx.state.review));
    const issues = review.issues;
    await reviewChapter(
      ctx.target.path,
      {
        chapterId: req.chapterId,
        expectedRevision: prepared.revision,
        verdict: review.verdict === "pass" && issues.length > 0 ? "revise" : review.verdict,
        quotes: issues.map((issue) => issue.quote),
      },
      ctx.lock,
    );
  },
};
