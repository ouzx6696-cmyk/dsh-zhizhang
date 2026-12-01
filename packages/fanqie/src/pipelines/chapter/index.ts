import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, resolveResourcePath, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import {
  buildDeliveryMarker,
  definePipeline,
  isAlreadyDelivered,
  type ContextPacket,
  type DeliveryReceipt,
  type PipelineDefinition,
} from "@zhizhang/core/pipeline";
import { createBibleStore } from "../../bible/store.js";
import { formatInspectHintsForReview, inspectChapterText } from "../../domain/inspect.js";
import { prepareChapterContext, stitchContinuation, verifyLockedPrefix } from "./prepare.js";
import {
  beatsFromBrief,
  countChineseWords,
  draftCountForGrade,
  gateDraft,
  routeForBranch,
} from "./rules.js";
import {
  ChapterPipelineReq,
  type ChapterPipelineState,
  type ChapterReq,
  type ChapterRunResult,
  type ReviewResult,
  type RouteCandidateRecord,
} from "./schemas.js";
import {
  beatsStage,
  draftStage,
  makeReviewStage,
  makeReviseStage,
  selectRoutesStage,
} from "./stages.js";

export * from "./schemas.js";
export * from "./rules.js";
export * from "./stages.js";

const MAX_AUTO_REVISE_ROUNDS = 1;

export const chapterPipeline: PipelineDefinition<
  ChapterReq,
  ChapterRunResult,
  ChapterPipelineState
> = definePipeline<ChapterReq, ChapterRunResult, ChapterPipelineState>({
  kind: "fanqie.chapter",
  request: ChapterPipelineReq,
  async context(target, req, env) {
    const clock = env.clock ?? systemClock;
    const lock = env.lock ?? createLockService(clock);
    return {
      runId: `run-${clock.now()}`,
      target,
      request: req,
      state: {},
      clock,
      lock,
      contextTokens: env.contextTokens,
      profileId: env.profileId,
      profile: env.profile,
      profileRoots: env.profileRoots,
    };
  },
  async run(runner, ctx) {
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleStore = createBibleStore(lock, clock);

    const prepared = await runner.local("prepare", async () =>
      prepareChapterContext(ctx, bibleStore),
    );

    ctx.state.outlineText = prepared.outlineText;
    ctx.state.grade = prepared.grade;
    ctx.state.pace = prepared.pace;
    ctx.state.appliedCardIds = prepared.appliedCardIds;
    ctx.state.derivedFrom = prepared.derivedFrom;
    const packet: ContextPacket = prepared.packet;

    // 1. beats：若作者已在任务单确认节拍则直接跳过 LLM 调用
    const agreedBeats = ctx.request.brief?.agreedBeats?.filter((b) => b.trim().length > 0);
    const beats =
      agreedBeats && agreedBeats.length > 0
        ? await runner.local("beats-from-brief", async () => beatsFromBrief(agreedBeats))
        : await runner.stage(beatsStage, packet);
    ctx.state.beats = beats;

    // 2. draft（默认单轨直出；关键章 golden=true 差异化 2–3 路线扇出）
    const totalBranches = draftCountForGrade(
      ctx.request.grade ?? prepared.grade,
      ctx.request.golden === "true",
    );
    const baselineWords = prepared.existingPrefix
      ? countChineseWords(prepared.existingPrefix)
      : undefined;
    const rawDraftEntries = runner.fanOutEntries
      ? await runner.fanOutEntries(draftStage, packet)
      : (await runner.fanOut(draftStage, packet)).map((value, branchIndex) => ({
          branchIndex,
          value,
        }));
    const draftEntries = prepared.existingPrefix
      ? rawDraftEntries.map((entry) => ({
          branchIndex: entry.branchIndex,
          value: stitchContinuation(
            prepared.existingPrefix ?? "",
            entry.value,
            prepared.existingTitle ?? ctx.request.chapterId,
          ),
        }))
      : rawDraftEntries;

    // 3. gate（篇幅 / 占位符 / 禁区项 / 续写增量）
    const gateResults = await runner.local("gate", async () => {
      const reports = draftEntries.map((entry) => {
        const route = routeForBranch(entry.branchIndex, totalBranches);
        return {
          idx: entry.branchIndex,
          draft: entry.value,
          routeLabel: route?.label ?? "标准直出",
          report: gateDraft(entry.value, {
            targetWords: prepared.targetWords,
            baselineWords,
            pace: prepared.pace,
          }),
        };
      });
      const passing = reports.filter((r) => r.report.passed);
      if (passing.length === 0) {
        const reasons = reports.flatMap((r) => r.report.reasons).slice(0, 6);
        throw new AppError(
          "model.output_invalid",
          `所有候选稿未通过基础门禁：${reasons.join("；")}`,
          { reasons },
        );
      }
      return passing;
    });

    ctx.state.passingDrafts = gateResults.map((g) => ({
      draft: g.draft,
      routeIndex: g.idx,
      routeLabel: g.routeLabel,
    }));

    // 4. 多路线一次性轻量对比并保留所有过门禁方案交作者选择
    let primaryIdx = 0;
    let routeSummaries: string[] = [];
    if (gateResults.length > 1) {
      const selected = await runner.stage(selectRoutesStage, packet);
      primaryIdx = Math.min(Math.max(0, selected.bestIndex), gateResults.length - 1);
      routeSummaries = selected.summaries;
    }

    let chosen = gateResults[primaryIdx].draft;
    let chosenGate = gateResults[primaryIdx].report;
    const primaryRouteIndex = gateResults[primaryIdx].idx;
    const primaryRouteLabel = gateResults[primaryIdx].routeLabel;
    const primaryRouteSummary = routeSummaries[primaryIdx];

    const alternatives: RouteCandidateRecord[] =
      gateResults.length > 1
        ? gateResults
            .filter((_, i) => i !== primaryIdx)
            .map((entry) => {
              const origPos = gateResults.indexOf(entry);
              return {
                title: entry.draft.title,
                body: entry.draft.body,
                gate: entry.report,
                routeIndex: entry.idx,
                routeLabel: entry.routeLabel,
                routeSummary: routeSummaries[origPos],
                isPrimary: false,
              };
            })
        : [];

    ctx.state.currentDraft = chosen;
    ctx.state.mechanicalHints = formatInspectHintsForReview(
      inspectChapterText(chosen.body, { pace: prepared.pace }),
    );

    // 5. 一次合并审读（连续性 + 读者体验）+ 最多 1 轮精准修稿与复审
    let editorPass = false;
    let editorRejections = 0;
    let latestReview: ReviewResult = await runner.stage(makeReviewStage(1), packet);

    if (latestReview.verdict === "pass" && latestReview.issues.length === 0) {
      editorPass = true;
    } else if (MAX_AUTO_REVISE_ROUNDS >= 1) {
      editorRejections = 1;
      ctx.state.pendingIssues = latestReview.issues;
      const revised = await runner.stage(makeReviseStage(1), packet);

      if (prepared.existingPrefix && !verifyLockedPrefix(prepared.existingPrefix, revised.body)) {
        latestReview = {
          verdict: "reject",
          issues: [
            ...latestReview.issues,
            {
              kind: "continuity",
              quote: "",
              issue: "自动修稿改动了已锁定的半章前缀",
              fix: "已回退保留上一版通过门禁的候选稿，请作者审阅决定",
            },
          ],
          summary: `${latestReview.summary}（修稿改动了已锁定前缀，已回退保留上一版候选稿）`,
        };
      } else {
        const revisedGate = await runner.local("gate-revise-1", async () =>
          gateDraft(revised, {
            targetWords: prepared.targetWords,
            baselineWords,
            pace: prepared.pace,
          }),
        );
        if (!revisedGate.passed) {
          latestReview = {
            verdict: "reject",
            issues: [
              ...latestReview.issues,
              {
                kind: "reader",
                quote: "",
                issue: `自动修稿未通过门禁：${revisedGate.reasons.join("；")}`,
                fix: "已保留上一版通过门禁的候选稿，请作者审阅决定",
              },
            ],
            summary: `${latestReview.summary}（修稿未通过门禁，已回退保留上一版候选稿）`,
          };
        } else {
          chosen = revised;
          chosenGate = revisedGate;
          ctx.state.currentDraft = chosen;
          ctx.state.mechanicalHints = formatInspectHintsForReview(
            inspectChapterText(chosen.body, { pace: prepared.pace }),
          );
          latestReview = await runner.stage(makeReviewStage(2), packet);
          if (latestReview.verdict === "pass" && latestReview.issues.length === 0) {
            editorPass = true;
          }
        }
      }
    }

    return {
      title: chosen.title,
      body: chosen.body,
      beats,
      gate: chosenGate,
      review: latestReview,
      editorPass,
      editorRejections,
      ...(prepared.derivedFrom ? { derivedFrom: prepared.derivedFrom } : {}),
      ...(alternatives.length > 0
        ? {
            routeGroup: ctx.runId,
            routeIndex: primaryRouteIndex,
            routeLabel: primaryRouteLabel,
            routeSummary: primaryRouteSummary,
            alternatives,
          }
        : {}),
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const req = ctx.request;
    const candDir = resolveResourcePath(ctx.target.path, "candidates", req.chapterId);
    const marker = path.join(candDir, `${ctx.runId}.marker.json`);
    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(res.body),
        summary: "已幂等交付",
      };
    }

    const deliveredPaths: string[] = [];
    const candFile = path.join(candDir, `${ctx.runId}.md`);
    const metaFile = path.join(candDir, `${ctx.runId}.meta.json`);
    await atomicWrite(candFile, `# ${res.title}\n\n${res.body}`);
    await atomicWrite(
      metaFile,
      JSON.stringify(
        {
          runId: ctx.runId,
          chapterId: req.chapterId,
          title: res.title,
          wordCount: res.gate.wordCount,
          editorPass: res.editorPass,
          editorRejections: res.editorRejections,
          bodyHash: sha256(res.body),
          review: res.review,
          beats: res.beats,
          ...(res.routeGroup ? { routeGroup: res.routeGroup, isPrimary: true } : {}),
          ...(res.routeIndex !== undefined ? { routeIndex: res.routeIndex } : {}),
          ...(res.routeLabel ? { routeLabel: res.routeLabel } : {}),
          ...(res.routeSummary ? { routeSummary: res.routeSummary } : {}),
          ...(req.brief ? { brief: req.brief } : {}),
          ...(Array.isArray(ctx.state.appliedCardIds)
            ? { appliedCardIds: ctx.state.appliedCardIds }
            : {}),
          ...(res.derivedFrom ? { derivedFrom: res.derivedFrom } : {}),
          ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
        },
        null,
        2,
      ),
    );
    deliveredPaths.push(candFile, metaFile);

    if (res.alternatives && res.alternatives.length > 0 && res.routeGroup) {
      for (const alt of res.alternatives) {
        const altId = `${ctx.runId}-r${alt.routeIndex + 1}`;
        const altMd = path.join(candDir, `${altId}.md`);
        const altMeta = path.join(candDir, `${altId}.meta.json`);
        await atomicWrite(altMd, `# ${alt.title}\n\n${alt.body}`);
        await atomicWrite(
          altMeta,
          JSON.stringify(
            {
              runId: ctx.runId,
              chapterId: req.chapterId,
              title: alt.title,
              wordCount: alt.gate.wordCount,
              editorPass: false,
              editorRejections: 0,
              reviewPerformed: false,
              bodyHash: sha256(alt.body),
              review: {
                verdict: "revise",
                issues: [],
                summary: alt.routeSummary ?? `备选路线：${alt.routeLabel}`,
              },
              routeGroup: res.routeGroup,
              routeIndex: alt.routeIndex,
              routeLabel: alt.routeLabel,
              ...(alt.routeSummary ? { routeSummary: alt.routeSummary } : {}),
              isPrimary: false,
              ...(res.derivedFrom ? { derivedFrom: res.derivedFrom } : {}),
              ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
            },
            null,
            2,
          ),
        );
        deliveredPaths.push(altMd, altMeta);
      }
    }

    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, res.body));
    const totalRoutes = 1 + (res.alternatives?.length ?? 0);
    const routeNote = totalRoutes > 1 ? `，含 ${totalRoutes} 套差异化方案` : "";
    return {
      runId: ctx.runId,
      deliveredPaths,
      contentHash: sha256(res.body),
      summary: `已交付候选稿「${res.title}」（${res.gate.wordCount} 字${routeNote}，${res.editorPass ? "编辑通过" : "待作者裁决"}）`,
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
});
