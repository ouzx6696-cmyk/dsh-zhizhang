/**
 * 番茄长篇确定性本地质检门禁与 X 光片工具（零模型成本，readonly: true，MCP 可用）：
 * quality_gate — 机械质检、半章前缀锁、全书导出预检、去章题接缝直连(seam)、
 * 面板数值单调性追踪(panels)、30/80/150 章文风 X 光片(profile_compare)、溢出引用审计(audit_refs)与按幕整体验收(act)。
 */
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { createBibleStore } from "../bible/store.js";
import { seamTimeJumpWarning } from "../bible/view.js";
import { readCandidate } from "../commands/candidate.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { preflightBookExport } from "../commands/export-preflight.js";
import { readWorkPlan } from "../commands/plan.js";
import { resolveWorkPace } from "../context/pace-resolve.js";
import {
  auditBookRefs,
  compareStyleProfile,
  inspectSeam,
  tracePanels,
} from "../domain/diagnostics.js";
import { DEFAULT_TARGET_WORDS, gateDraft, verifyLockedPrefix } from "../domain/draft-rules.js";
import { formatInspectHintsForReview, inspectChapterText } from "../domain/inspect.js";
import { readWorkMeta } from "../storage/work.js";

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
      "chapter",
      "range",
      "export",
      "seam",
      "panels",
      "profile_compare",
      "audit_refs",
      "act",
    ),
    "质检范围：text/chapter/range/export/seam(去章题直连接缝)/panels(面板单调追踪)/profile_compare(文风X光片)/audit_refs(溢出引用审计)/act(按幕整体验收机械检)",
  ),
  chapterId: desc(opt(str({ min: 1 })), "目标章节 ID（chapter/seam，或校验半章前缀）"),
  candidateId: desc(opt(str({ min: 1 })), "沙箱候选稿 ID（scope=seam 可选，用于核查刚暂存草稿）"),
  actId: desc(opt(str({ min: 1, max: 60 })), "幕 ID（scope=act 可选）"),
  title: desc(opt(str({ max: 200 })), "待检标题（scope=text 可选）"),
  text: desc(opt(str({ max: 80_000 })), "待检正文文本（scope=text 必填；scope=seam 可选）"),
  startPosition: desc(opt(int({ min: 1 })), "起始章号（range/panels/profile_compare/act）"),
  endPosition: desc(opt(int({ min: 1 })), "终止章号（range/panels/profile_compare/act）"),
  baselineStart: desc(opt(int({ min: 1 })), "基准起始章号（scope=profile_compare，默认 1）"),
  baselineEnd: desc(opt(int({ min: 1 })), "基准终止章号（scope=profile_compare，默认 20）"),
  finalOnly: desc(opt(bool), "是否仅预检已定稿章节（scope=export，默认 false）"),
});

export function fanqieGateTools(work: string): ToolDefinition[] {
  const qualityGateTool = defineTool({
    name: "quality_gate",
    description:
      "零模型成本运行番茄确定性规则质检与诊断：机械门禁、接缝直连(seam)、面板数值单调性(panels)、30/80/150章文风X光片(profile_compare)、溢出引用审计(audit_refs)与按幕验收(act)。",
    params: QualityGateArgs,
    roles: ALL_ROLES,
    readonly: true,
    async run(args: Infer<typeof QualityGateArgs>, ctx: ToolCtx) {
      const [meta, pace] = await Promise.all([
        readWorkMeta(work).catch(() => undefined),
        resolveWorkPace(work),
      ]);
      const targetWords = meta?.settings.targetWords ?? DEFAULT_TARGET_WORDS;
      const lock = ctx.lock ?? createLockService(ctx.clock ?? systemClock);
      const readonlyOpts = ctx.readonly ? { readonly: true } : undefined;

      if (args.scope === "export") {
        return preflightBookExport(work, { finalOnly: args.finalOnly ?? false });
      }

      if (args.scope === "audit_refs") {
        const [rows, bible, plan] = await Promise.all([
          listChapters(work, readonlyOpts),
          createBibleStore(lock, ctx.clock ?? systemClock).read(work),
          readWorkPlan(work),
        ]);
        const maxPos = rows.reduce((m, r) => Math.max(m, r.position), 0);
        return auditBookRefs({
          maxChapterPosition: maxPos,
          bible,
          volumes: plan.volumes,
          outlines: plan.outlines,
        });
      }

      if (args.scope === "text") {
        const body = args.text?.trim() ?? "";
        if (!body)
          throw new AppError("input.invalid", "scope=text 需要提供 text", { field: "text" });
        const plan = args.chapterId ? await readWorkPlan(work).catch(() => undefined) : undefined;
        const posMatch = args.chapterId ? /(\d+)$/.exec(args.chapterId) : null;
        const rhythmIntent = posMatch
          ? plan?.outlines.find((o) => o.position === Number(posMatch[1]))?.rhythmIntent
          : undefined;
        const gate = gateDraft(
          { title: args.title?.trim() || "未命名", body },
          { targetWords, pace, rhythmIntent },
        );
        const inspected = inspectChapterText(body, { pace });
        let prefixOk = true;
        if (args.chapterId) {
          const existing = await readChapter(work, args.chapterId).catch(() => undefined);
          if (existing?.body.trim()) prefixOk = verifyLockedPrefix(existing.body, body);
        }
        return {
          pace,
          targetWords,
          passed: gate.passed && prefixOk,
          prefixOk,
          gate,
          hardIssues: inspected.hardIssues,
          softHints: inspected.softHints,
          reviewHints: formatInspectHintsForReview(inspected),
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
        const prev = [...rows]
          .filter((r) => r.position < currPos)
          .sort((a, b) => b.position - a.position)[0];
        if (!prev) {
          return {
            currChapterId: currChapterId ?? "draft",
            issues: [],
            note: "当前为首章，无需核查接缝。",
          };
        }
        const [prevDoc, bible] = await Promise.all([
          readChapter(work, prev.id),
          createBibleStore(lock, ctx.clock ?? systemClock)
            .read(work)
            .catch(() => undefined),
        ]);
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
        const picked = rows.filter((r) => r.position >= start && r.position <= end).slice(0, 50);
        const docs = await Promise.all(
          picked.map(async (r) => ({
            chapterId: r.id,
            position: r.position,
            body: (await readChapter(work, r.id)).body,
          })),
        );
        return tracePanels(docs);
      }

      if (args.scope === "profile_compare") {
        const maxPos = rows.reduce((m, r) => Math.max(m, r.position), 0);
        const baseStart = args.baselineStart ?? 1;
        const baseEnd =
          args.baselineEnd ?? Math.max(baseStart, Math.min(baseStart + 19, maxPos || baseStart));
        const recentEnd = args.endPosition ?? maxPos;
        const recentStart = args.startPosition ?? Math.max(1, recentEnd - 9);
        const baseRows = rows
          .filter((r) => r.position >= baseStart && r.position <= baseEnd)
          .slice(0, 30);
        const recentRows = rows
          .filter((r) => r.position >= recentStart && r.position <= recentEnd)
          .slice(0, 30);
        const [baseDocs, recentDocs] = await Promise.all([
          Promise.all(baseRows.map((r) => readChapter(work, r.id).then((d) => d.body))),
          Promise.all(recentRows.map((r) => readChapter(work, r.id).then((d) => d.body))),
        ]);
        return compareStyleProfile(baseDocs, recentDocs);
      }

      if (args.scope === "act") {
        const plan = await readWorkPlan(work);
        const act = args.actId
          ? plan.volumes.flatMap((v) => v.acts ?? []).find((a) => a.id === args.actId)
          : undefined;
        const start = args.startPosition ?? act?.startChapter ?? 1;
        const end = args.endPosition ?? act?.endChapter ?? start + 14;
        const picked = rows.filter((r) => r.position >= start && r.position <= end).slice(0, 20);
        const docs = await Promise.all(
          picked.map(async (r) => ({ row: r, doc: await readChapter(work, r.id) })),
        );
        const bible = await createBibleStore(lock, ctx.clock ?? systemClock)
          .read(work)
          .catch(() => undefined);
        const qaChapters = docs.map(({ row, doc }) => {
          const report = inspectChapterText(doc.body, { pace });
          return {
            chapterId: row.id,
            position: row.position,
            title: row.title,
            passed: report.passed,
            hardIssues: report.hardIssues,
          };
        });
        const seams = [];
        for (let i = 1; i < docs.length; i++) {
          const s = inspectSeam({
            prevChapterId: docs[i - 1].row.id,
            currChapterId: docs[i].row.id,
            prevBody: docs[i - 1].doc.body,
            currBody: docs[i].doc.body,
            timeJumpWarning: seamTimeJumpWarning(bible, docs[i - 1].row.position),
          });
          if (s.issues.length > 0) seams.push(s);
        }
        const panels = tracePanels(
          docs.map(({ row, doc }) => ({
            chapterId: row.id,
            position: row.position,
            body: doc.body,
          })),
        );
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
          range: { start, end, chapterCount: docs.length },
          mechanicalPassed:
            docs.length > 0 &&
            qaChapters.every((c) => c.passed) &&
            panels.monotonicAlerts.length === 0,
          ...(docs.length === 0 ? { note: "当前验收范围内尚无可检章节正文。" } : {}),
          qaFailures: qaChapters.filter((c) => !c.passed),
          seamIssues: seams,
          monotonicAlerts: panels.monotonicAlerts,
          acceptanceFourQuestions: [
            "1. 弧线与兑现：本幕期待、阻力与不可逆后果是否闭环，读者还想不想点下一幕？",
            "2. 接缝与限知：去章题直连有无微倒带、跨多日误用昨天、同场跳脑或异地全知？",
            "3. 现场感与人物：是否滑向报告总结、群演合唱或工具人配角？",
            "4. 数值与热态沉降：面板单调守恒是否过关，是否已准备幕末热态三向沉降与快照？",
          ],
        };
      }

      const picked =
        args.scope === "chapter"
          ? rows.filter((r) => r.id === args.chapterId)
          : rows
              .filter(
                (r) =>
                  r.position >= (args.startPosition ?? 1) &&
                  r.position <= (args.endPosition ?? (args.startPosition ?? 1) + 29),
              )
              .slice(0, 30);

      if (args.scope === "chapter" && picked.length === 0) {
        throw new AppError("input.not_found", `未找到章节：${args.chapterId ?? ""}`, {
          chapterId: args.chapterId,
        });
      }

      const chapters = await Promise.all(
        picked.map(async (row) => {
          const doc = await readChapter(work, row.id);
          const report = inspectChapterText(doc.body, { pace });
          return {
            chapterId: row.id,
            position: row.position,
            title: row.title,
            status: row.status,
            passed: report.passed,
            metrics: report.metrics,
            hardIssues: report.hardIssues,
            softHints: report.softHints,
          };
        }),
      );

      const count = chapters.length;
      const avgHanCount =
        count > 0 ? Math.round(chapters.reduce((s, c) => s + c.metrics.hanCount, 0) / count) : 0;
      const avgDialogueRatio =
        count > 0
          ? Math.round((chapters.reduce((s, c) => s + c.metrics.dialogueRatio, 0) / count) * 10) /
            10
          : 0;
      return { pace, count, avgHanCount, avgDialogueRatio, chapters };
    },
  });

  return [qualityGateTool];
}
