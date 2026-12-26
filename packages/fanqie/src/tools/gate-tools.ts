/**
 * 番茄长篇确定性本地质检门禁与双轨诊断工具（零模型成本，readonly: true，MCP 可用）：
 * quality_gate — 机械质检 + 双轨 20 诊断码（卫生复核与生命力提示）、
 * 18 项节奏指标、近 10 章声线基准卡、跨章漂移趋势、接缝直连与起收同质(seam)、
 * 面板数值单调性追踪(panels)、文风 X 光片(profile_compare)、溢出与悬空引用审计(audit_refs)与按幕验收(act)。
 */
import { mapFiles } from "@zhizhang/core/fs";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { arr, bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { createBibleStore } from "../bible/store.js";
import { seamTimeJumpWarning } from "../bible/view.js";
import { readCandidate } from "../commands/candidate.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { preflightBookExport } from "../commands/export-preflight.js";
import { changedDuringInspection, inspectWorkCommand } from "../commands/inspect.js";
import { readWorkPlan } from "../commands/plan.js";
import { resolveReaderPromise, promiseCheckpoint } from "../context/reader-promise.js";
import { locatePromiseEvidence, PromiseEvidenceSchema } from "../domain/promise-evidence.js";
import { resolveWorkPace } from "../context/pace-resolve.js";
import {
  auditBookRefs,
  compareStyleProfile,
  inspectActRadar,
  inspectDuplicateTitles,
  inspectSeam,
  tracePanels,
} from "../domain/diagnostics.js";
import { DEFAULT_TARGET_WORDS, gateDraft, verifyLockedPrefix } from "../domain/draft-rules.js";
import { formatInspectHintsForReview, inspectChapterText } from "../domain/inspect.js";
import { readWorkMeta } from "../storage/work.js";
import { computeSerialBuffer } from "../view/snapshot.js";
import { chapterPositionFromId } from "../domain/chapter.js";

const ALL_ROLES: readonly Role[] = [
  "lead",
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
];

const QualityGateArgs = obj({
  scope: desc(
    lit(
      "text",
      "candidate",
      "chapter",
      "range",
      "export",
      "seam",
      "panels",
      "profile_compare",
      "audit_refs",
      "act",
    ),
    "质检范围：text/candidate/chapter/range/export/seam(去章题直连接缝)/panels(面板单调追踪)/profile_compare(文风X光片)/audit_refs(溢出与悬空引用审计)/act(按幕整体验收+漂移雷达)",
  ),
  chapterId: desc(opt(str({ min: 1 })), "目标章节 ID（chapter/seam，或校验半章前缀）"),
  candidateId: desc(
    opt(str({ min: 1 })),
    "候选稿 ID（candidate 必填，chapter/seam 可选，须同时提供 chapterId）",
  ),
  actId: desc(opt(str({ min: 1, max: 60 })), "幕 ID（scope=act 可选）"),
  title: desc(opt(str({ max: 200 })), "待检标题（scope=text 可选）"),
  text: desc(opt(str({ max: 80_000 })), "待检正文文本（scope=text 必填；scope=seam 可选）"),
  startPosition: desc(opt(int({ min: 1 })), "起始章号（range/panels/profile_compare/act）"),
  endPosition: desc(opt(int({ min: 1 })), "终止章号（range/panels/profile_compare/act）"),
  baselineStart: desc(opt(int({ min: 1 })), "基准起始章号（scope=profile_compare，默认 1）"),
  baselineEnd: desc(opt(int({ min: 1 })), "基准终止章号（scope=profile_compare，默认 20）"),
  finalOnly: desc(opt(bool), "是否仅预检已定稿章节（scope=export，默认 false）"),
  codes: desc(
    opt(arr(str({ min: 1, max: 40 }), { max: 21 })),
    "只筛选展示明细，不改变全量机械与卫生结论（如 first_order_cliche）",
  ),
  promiseEvidence: desc(
    opt(PromiseEvidenceSchema),
    "scope=act：传入当前正文 revision 与发生选择、产生后果的两处有序原句；只定位，不替作者判定题材兑现。",
  ),
  summaryOnly: desc(opt(bool), "是否仅返回汇总统计与诊断码计数（省 token）"),
});

function coverage(
  start: number,
  end: number,
  requested: { id: string; position: number }[],
  failedIds: string[],
  changedIds: string[],
) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start)
    throw new AppError("input.invalid", "请检查起止章号");
  const failed = new Set([...failedIds, ...changedIds]);
  const checked = requested.filter((row) => !failed.has(row.id));
  const positions = new Set(requested.map((row) => row.position));
  const missingPositions: number[] = [];
  for (let i = start; i <= end && missingPositions.length < 100; i++)
    if (!positions.has(i)) missingPositions.push(i);
  const missingCount = end - start + 1 - positions.size;
  return {
    start,
    end,
    requestedCount: end - start + 1,
    checkedIds: checked.map((row) => row.id),
    failedIds,
    changedIds,
    missingPositions,
    missingCount,
    complete: missingCount === 0 && failed.size === 0 && checked.length === positions.size,
  };
}

export function fanqieGateTools(work: string): ToolDefinition[] {
  const qualityGateTool = defineTool({
    name: "quality_gate",
    description:
      "番茄双轨 20 码确定性质检。支持候选稿、正文、章区、整幕，附接缝、重题、声线漂移、存稿续航。轨二仅供实读复核，严格风味契约的硬穿帮另列硬伤。",
    params: QualityGateArgs,
    roles: ALL_ROLES,
    readonly: true,
    async run(args: Infer<typeof QualityGateArgs>, ctx: ToolCtx) {
      const [meta, pace, plan] = await Promise.all([
        readWorkMeta(work),
        resolveWorkPace(work),
        readWorkPlan(work).catch(() => ({
          volumes: [],
          outlines: [],
          card: undefined,
          foundation: undefined,
        })),
      ]);
      const genre = plan.card?.genre ?? "";
      const targetWords = meta.settings.targetWords ?? DEFAULT_TARGET_WORDS;
      const writing = meta.writing;
      const lock = ctx.lock ?? createLockService(ctx.clock ?? systemClock);
      const readonlyOpts = ctx.readonly ? { readonly: true } : undefined;
      const codeFilter = args.codes?.length ? new Set(args.codes) : null;

      if (args.scope === "export") {
        return preflightBookExport(work, { finalOnly: args.finalOnly ?? false });
      }

      if (args.scope === "audit_refs") {
        const [rows, bible] = await Promise.all([
          listChapters(work, readonlyOpts),
          createBibleStore(lock, ctx.clock ?? systemClock).read(work),
        ]);
        const maxPos = rows.reduce((m, r) => Math.max(m, r.position), 0);
        return auditBookRefs({
          maxChapterPosition: maxPos,
          bible,
          volumes: plan.volumes,
          outlines: plan.outlines,
        });
      }

      const candidateScope =
        args.scope === "candidate" || (args.scope === "chapter" && args.candidateId);
      if (args.scope === "text" || candidateScope) {
        if (candidateScope && (!args.chapterId || !args.candidateId || args.text !== undefined))
          throw new AppError(
            "input.invalid",
            "检查候选请仅指定 chapterId 与 candidateId，不可混入 text",
          );
        const candidate =
          candidateScope && args.chapterId && args.candidateId
            ? await readCandidate(work, args.chapterId, args.candidateId)
            : undefined;
        const body = candidate?.body ?? args.text ?? "";
        if (!body.trim())
          throw new AppError("input.invalid", "scope=text 需要提供 text", { field: "text" });
        const position = args.chapterId ? chapterPositionFromId(args.chapterId) : undefined;
        const rhythmIntent = plan.outlines.find((o) => o.position === position)?.rhythmIntent;
        const title = candidate?.title ?? (args.title?.trim() || "未命名");
        const gate = gateDraft(
          { title, body },
          { targetWords, pace, genre, rhythmIntent, writing },
        );
        const inspected = inspectChapterText(body, {
          title,
          pace,
          genre,
          writing,
          expectedPosition: position,
        });
        const dual = inspected.dualTrack;
        const track1 = (dual?.track1 ?? []).filter((d) => !codeFilter || codeFilter.has(d.code));
        const track2 = (dual?.track2 ?? []).filter((d) => !codeFilter || codeFilter.has(d.code));
        let prefixOk = true;
        if (args.chapterId) {
          const existing = await readChapter(work, args.chapterId).catch(() => undefined);
          if (existing?.body.trim()) prefixOk = verifyLockedPrefix(existing.body, body);
        }
        return {
          ...(args.chapterId ? { chapterId: args.chapterId } : {}),
          ...(candidate ? { candidateId: args.candidateId, revision: candidate.revision } : {}),
          exemptions: dual?.exemptions.filter((d) => !codeFilter || codeFilter.has(d.code)),
          hanCount: dual?.hanCount,
          pace,
          genre: genre || null,
          targetWords,
          passed: gate.passed && prefixOk,
          hygienePassed: dual?.hygienePassed ?? true,
          mechanicalPassed: gate.passed && prefixOk && (dual?.hygienePassed ?? true),
          hiddenHygieneIssues: (dual?.track1.length ?? 0) - track1.length,
          prefixOk,
          gate: { ...gate, track1, track2 },
          hardIssues: inspected.hardIssues,
          softHints: inspected.softHints,
          track1,
          track2,
          ...(dual ? { rhythm: dual.rhythm, fanqieCount: dual.fanqieCount } : {}),
          reviewHints: formatInspectHintsForReview({
            ...inspected,
            dualTrack: dual && { ...dual, track1, track2 },
          }),
        };
      }

      const rows = await listChapters(work, readonlyOpts);

      if (args.scope === "seam") {
        const currRow = args.chapterId ? rows.find((r) => r.id === args.chapterId) : rows.at(-1);
        const currChapterId = args.chapterId ?? currRow?.id ?? null;
        if (!currChapterId && !args.text?.trim()) {
          return { currChapterId: null, issues: [], note: "当前尚无章节，无需核查接缝。" };
        }
        let currBody: string;
        if (args.text?.trim()) {
          currBody = args.text;
        } else if (args.candidateId && currChapterId) {
          currBody = (await readCandidate(work, currChapterId, args.candidateId)).body;
        } else if (currRow) {
          currBody = (await readChapter(work, currRow.id)).body;
        } else {
          throw new AppError("input.not_found", `未找到章节：${args.chapterId ?? ""}`);
        }
        const parsedPos = currChapterId ? /(\d+)$/.exec(currChapterId) : null;
        const currPos =
          currRow?.position ??
          (parsedPos ? Number(parsedPos[1]) : (rows.at(-1)?.position ?? 0) + 1);
        const sources = rows.filter((r) => r.position === currPos - 1);
        const prev = sources[0];
        if (!prev || sources.length !== 1) {
          const first = currPos <= 1 && !sources.length;
          return {
            currChapterId: currChapterId ?? "draft",
            issues: [],
            complete: first,
            note: first
              ? "当前为首章，无需核查接缝。"
              : "上章缺失或有同号章，不能用更早正文代替，请确认紧邻上章。",
          };
        }
        const [prevDoc, bible] = await Promise.all([
          readChapter(work, prev.id),
          createBibleStore(lock, ctx.clock ?? systemClock)
            .read(work)
            .catch(() => undefined),
        ]);
        if (!prevDoc.body.trim() || !currBody.trim())
          return {
            currChapterId: currChapterId ?? "draft",
            issues: [],
            complete: false,
            note: "接缝一端缺少正文。",
          };
        return inspectSeam({
          prevChapterId: prev.id,
          currChapterId: currChapterId ?? "draft",
          prevBody: prevDoc.body,
          currBody,
          timeJumpWarning: seamTimeJumpWarning(bible, prev.position),
        });
      }

      if (args.scope === "panels") {
        const start = args.startPosition ?? 1;
        const end = args.endPosition ?? start + 49;
        const picked = rows.filter((r) => r.position >= start && r.position <= end);
        const docs = await mapFiles(picked, async (r) => ({
          chapterId: r.id,
          position: r.position,
          body: (await readChapter(work, r.id)).body,
        }));
        return tracePanels(docs);
      }

      if (args.scope === "profile_compare") {
        const maxPos = rows.reduce((m, r) => Math.max(m, r.position), 0);
        const baseStart = args.baselineStart ?? 1;
        const baseEnd =
          args.baselineEnd ?? Math.max(baseStart, Math.min(baseStart + 19, maxPos || baseStart));
        const recentEnd = args.endPosition ?? maxPos;
        const recentStart = args.startPosition ?? Math.max(1, recentEnd - 9);
        const baseRows = rows.filter((r) => r.position >= baseStart && r.position <= baseEnd);
        const recentRows = rows.filter((r) => r.position >= recentStart && r.position <= recentEnd);
        const [baseDocs, recentDocs, workInspect] = await Promise.all([
          mapFiles(baseRows, (r) => readChapter(work, r.id).then((d) => d.body)),
          mapFiles(recentRows, (r) => readChapter(work, r.id).then((d) => d.body)),
          inspectWorkCommand(
            work,
            {
              rows,
              signal: ctx.signal,
              chapterIds: recentRows.map((r) => r.id),
              includeVoiceBaseline: true,
              readonly: ctx.readonly,
            },
            lock,
          ),
        ]);
        return {
          ...compareStyleProfile(baseDocs, recentDocs),
          voiceBaseline: workInspect.voiceBaseline ?? null,
          driftTrend: workInspect.driftTrend ?? null,
        };
      }

      if (args.scope === "act") {
        const act = args.actId
          ? plan.volumes.flatMap((v) => v.acts).find((a) => a.id === args.actId)
          : undefined;
        if (args.actId && !act) throw new AppError("input.not_found", "未找到指定幕");
        const start = args.startPosition ?? act?.startChapter ?? 1;
        const end = args.endPosition ?? act?.endChapter ?? start + 14;
        const picked = rows.filter((r) => r.position >= start && r.position <= end);
        const loaded = await mapFiles(
          picked,
          async (row) => {
            ctx.signal?.throwIfAborted();
            const doc = await readChapter(work, row.id).catch(() => undefined);
            return { row, doc };
          },
          8,
        );
        ctx.signal?.throwIfAborted();
        const docs = loaded.flatMap(({ row, doc }) =>
          doc && doc.meta.id === row.id && doc.meta.revision === row.revision ? [{ row, doc }] : [],
        );
        const failed = loaded
          .filter(
            ({ row, doc }) => !doc || doc.meta.id !== row.id || doc.meta.revision !== row.revision,
          )
          .map(({ row }) => row.id);

        const bible = await createBibleStore(lock, ctx.clock ?? systemClock)
          .read(work)
          .catch(() => undefined);
        const qaChapters = docs.map(({ row, doc }) => {
          const report = inspectChapterText(doc.body, {
            title: doc.meta.title || row.title,
            writing,
            pace,
            genre,
            expectedPosition: row.position,
          });
          return {
            chapterId: row.id,
            position: row.position,
            title: row.title,
            revision: row.revision,
            hanCount: report.metrics.hanCount,
            fanqieCount: report.dualTrack?.fanqieCount ?? 0,
            passed: report.passed,
            hygienePassed: report.dualTrack?.hygienePassed ?? true,
            hardIssues: report.hardIssues,
            track1:
              report.dualTrack?.track1.filter((d) => !codeFilter || codeFilter.has(d.code)) ?? [],
            track2:
              report.dualTrack?.track2.filter((d) => !codeFilter || codeFilter.has(d.code)) ?? [],
            exemptions:
              report.dualTrack?.exemptions.filter((d) => !codeFilter || codeFilter.has(d.code)) ??
              [],
          };
        });
        const radar = inspectActRadar(
          docs.map(({ row, doc }) => ({
            chapterId: row.id,
            position: row.position,
            title: doc.meta.title || row.title,
            body: doc.body,
            timeJumpWarning: seamTimeJumpWarning(bible, row.position),
          })),
          { pace, genre, writing },
        );
        const panels = tracePanels(
          docs.map(({ row, doc }) => ({
            chapterId: row.id,
            position: row.position,
            body: doc.body,
          })),
        );
        const anchor = await resolveReaderPromise(work, plan.card);
        const changed = await changedDuringInspection(work, picked, ctx.signal);
        const stale = new Set(changed);
        const checkpoints = docs.map(({ row, doc }) => ({
          chapterId: row.id,
          revision: doc.meta.revision,
          plan: promiseCheckpoint(row.position, plan.outlines),
          evidence: stale.has(row.id)
            ? { state: "stale" }
            : locatePromiseEvidence(row.id, doc.meta.revision, doc.body, args.promiseEvidence),
        }));
        const checked = coverage(start, end, picked, failed, changed);
        return {
          act: act
            ? {
                id: act.id,
                title: act.title,
                startChapter: act.startChapter,
                endChapter: act.endChapter,
                goal: act.goal,
                stateLockIn: act.stateLockIn ?? null,
                stateLockOut: act.stateLockOut ?? null,
              }
            : null,
          coverage: checked,
          complete: checked.complete,
          range: { start, end, chapterCount: docs.length },
          buffer: computeSerialBuffer(rows, meta),
          duplicateTitles: inspectDuplicateTitles(
            rows,
            plan.volumes,
            new Set(picked.map((r) => r.id)),
          ),
          totalHan: qaChapters.reduce((sum, c) => sum + c.hanCount, 0),
          totalFanqie: qaChapters.reduce((sum, c) => sum + c.fanqieCount, 0),
          ...(args.summaryOnly ? {} : { chapters: qaChapters }),
          mechanicalPassed:
            checked.complete &&
            docs.length > 0 &&
            qaChapters.every((c) => c.passed && c.hygienePassed) &&
            panels.monotonicAlerts.length === 0,
          hygienePassed:
            checked.complete && docs.length > 0 && qaChapters.every((c) => c.hygienePassed),
          ...(docs.length === 0 ? { note: "当前验收范围内尚无可检章节正文。" } : {}),
          qaFailures: qaChapters.filter((c) => !c.passed || !c.hygienePassed),
          seamIssues: radar.seamIssues,
          seamHints: radar.homogeneityAlerts,
          driftTrend: radar.driftTrend,
          crossChapterCliches: radar.crossChapterCliches,
          track1Summary: radar.track1Summary,
          track2Summary: radar.track2Summary,
          monotonicAlerts: panels.monotonicAlerts,
          promiseReview: {
            anchor: anchor ?? null,
            requiresAuthorReview: true,
            instruction:
              "定位仅证明原句存在。请核对读者期待如何改变人物选择、代价或后续行动；若暂缓，核对到期章与理由。缺引文不等于跑题。",
            checked: checkpoints.length,
            located: checkpoints.filter((c) => c.evidence.state === "located").length,
            due: checkpoints.filter((c) => c.plan.due.length).map((c) => c.chapterId),
            invalidDeferrals: checkpoints
              .filter((c) => c.plan.invalidDeferral)
              .map((c) => c.chapterId),
            ...(args.summaryOnly ? {} : { checkpoints }),
          },
          acceptanceFourQuestions: [
            "1. 弧线与兑现：本幕期待、阻力与不可逆后果是否闭环，读者还想不想点下一幕？",
            "2. 接缝与起收：去章题直连有无微倒带、连续时间跳转开篇、模板套句结尾或跨多日误用昨天？",
            "3. 现场感与漂移：双轨轨 1 是否清零、轨 2 生命力雷达与声线基准有无滑向厚段/脱水/报告腔？",
            "4. 数值与幕末结算：面板单调守恒是否过关，是否已准备按定稿刷新热态账并排下一幕章纲？",
          ],
        };
      }

      const picked =
        args.scope === "chapter"
          ? rows.filter((r) => r.id === args.chapterId)
          : rows.filter(
              (r) =>
                r.position >= (args.startPosition ?? 1) &&
                r.position <= (args.endPosition ?? (args.startPosition ?? 1) + 29),
            );

      if (args.scope === "chapter" && picked.length === 0) {
        throw new AppError("input.not_found", `未找到章节：${args.chapterId ?? ""}`, {
          chapterId: args.chapterId,
        });
      }

      const bodies = new Map<string, string>();
      const workInspect = await inspectWorkCommand(
        work,
        {
          rows,
          signal: ctx.signal,
          onBody: (id, body) => bodies.set(id, body),
          chapterIds: picked.map((r) => r.id),
          codes: args.codes,
          includeSeams: args.scope === "range",
          includeVoiceBaseline: args.scope === "range",
          includeOverdueForeshadowing: args.scope === "range",
          readonly: ctx.readonly,
        },
        lock,
      );

      const chapters = workInspect.chapters.map((item) => {
        const legacy = inspectChapterText(bodies.get(item.chapterId) ?? "", {
          title: item.title,
          writing,
          pace,
          genre,
          expectedPosition: item.position,
        });
        return {
          chapterId: item.chapterId,
          position: item.position,
          title: item.title,
          status: item.status,
          revision: item.revision,
          hanCount: item.report.hanCount,
          fanqieCount: item.report.fanqieCount,
          exemptions: item.report.exemptions,
          passed: item.report.passed,
          hygienePassed: item.report.hygienePassed,
          metrics: legacy.metrics,
          rhythm: item.report.rhythm,
          hardIssues: item.report.hardIssues,
          softHints: legacy.softHints,
          track1: item.report.track1,
          track2: item.report.track2,
        };
      });
      const start = args.scope === "chapter" ? picked[0].position : (args.startPosition ?? 1);
      const checked = coverage(
        start,
        args.scope === "chapter" ? start : (args.endPosition ?? start + 29),
        picked,
        workInspect.failedIds,
        workInspect.changedIds,
      );
      const count = chapters.length;
      const avgHanCount =
        count > 0 ? Math.round(chapters.reduce((s, c) => s + c.metrics.hanCount, 0) / count) : 0;
      const avgDialogueRatio =
        count > 0
          ? Math.round((chapters.reduce((s, c) => s + c.metrics.dialogueRatio, 0) / count) * 10) /
            10
          : 0;

      return {
        pace,
        genre: genre || null,
        count,
        coverage: checked,
        complete: checked.complete,
        mechanicalPassed:
          checked.complete && count > 0 && chapters.every((c) => c.passed && c.hygienePassed),
        hygienePassed: checked.complete && count > 0 && chapters.every((c) => c.hygienePassed),
        avgHanCount,
        avgDialogueRatio,
        hygieneFlagged: workInspect.hygieneFlagged,
        vitalityFlagged: workInspect.vitalityFlagged,
        codeCounts: workInspect.codeCounts,
        buffer: workInspect.buffer,
        duplicateTitles: workInspect.duplicateTitles,
        totalHan: workInspect.totalHan,
        totalFanqie: workInspect.totalFanqie,
        ...(workInspect.seams && !args.summaryOnly ? { seams: workInspect.seams } : {}),
        ...(workInspect.driftTrend !== undefined ? { driftTrend: workInspect.driftTrend } : {}),
        ...(workInspect.crossChapterCliches
          ? { crossChapterCliches: workInspect.crossChapterCliches }
          : {}),
        ...(workInspect.seamHints ? { seamHints: workInspect.seamHints } : {}),
        ...(workInspect.voiceBaseline !== undefined
          ? { voiceBaseline: workInspect.voiceBaseline }
          : {}),
        ...(workInspect.overdueForeshadowing
          ? { overdueForeshadowing: workInspect.overdueForeshadowing }
          : {}),
        ...(args.summaryOnly ? {} : { chapters }),
      };
    },
  });

  return [qualityGateTool];
}
