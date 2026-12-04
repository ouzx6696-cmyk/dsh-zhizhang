/**
 * 番茄长篇确定性本地质检门禁工具（零模型成本，readonly: true，MCP 可用）：
 * quality_gate — 统一驱动机械质检、篇幅/禁区门禁、半章前缀锁校验与导出预检。
 */
import { AppError } from "@zhizhang/core/errors";
import { bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { listChapters, readChapter } from "../commands/chapter.js";
import { preflightBookExport } from "../commands/export-preflight.js";
import { resolveWorkPace } from "../context/pace-resolve.js";
import { gateDraft, verifyLockedPrefix } from "../domain/draft-rules.js";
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
    lit("text", "chapter", "range", "export"),
    "质检范围：text(检查传入正文)/chapter(检查指定章)/range(批量巡检章范围)/export(全书导出预检)",
  ),
  chapterId: desc(opt(str({ min: 1 })), "目标章节 ID（scope=chapter，或用于校验半章前缀）"),
  title: desc(opt(str({ max: 200 })), "待检标题（scope=text 可选）"),
  text: desc(opt(str({ max: 80_000 })), "待检正文文本（scope=text 必填）"),
  startPosition: desc(opt(int({ min: 1 })), "批量巡检起始章号（scope=range）"),
  endPosition: desc(opt(int({ min: 1 })), "批量巡检终止章号（scope=range）"),
  finalOnly: desc(opt(bool), "是否仅预检已定稿章节（scope=export，默认 false）"),
});

export function fanqieGateTools(work: string): ToolDefinition[] {
  const qualityGateTool = defineTool({
    name: "quality_gate",
    description:
      "零模型成本运行番茄确定性规则质检：纯汉字数、对话占比、感叹号密度、硬伤残留、视角越界线索、半章前缀锁与全书导出预检。",
    params: QualityGateArgs,
    roles: ALL_ROLES,
    readonly: true,
    async run(args: Infer<typeof QualityGateArgs>, ctx: ToolCtx) {
      const [meta, pace] = await Promise.all([
        readWorkMeta(work).catch(() => undefined),
        resolveWorkPace(work),
      ]);
      const targetWords = meta?.settings.targetWords ?? 3000;

      if (args.scope === "export") {
        return preflightBookExport(work, { finalOnly: args.finalOnly ?? false });
      }

      if (args.scope === "text") {
        const body = args.text?.trim() ?? "";
        if (!body)
          throw new AppError("input.invalid", "scope=text 需要提供 text", { field: "text" });
        const gate = gateDraft(
          { title: args.title?.trim() || "未命名", body },
          { targetWords, pace },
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

      const rows = await listChapters(work, ctx.readonly ? { readonly: true } : undefined);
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
