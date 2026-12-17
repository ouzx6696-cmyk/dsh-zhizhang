/**
 * 今日头条只读与确定性质检原子工具（3 个，readonly: true）：
 * tt_read / tt_search_ledger / tt_quality_gate
 */
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { readJson, readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import { desc, int, isRecord, lit, obj, opt, record, str, type Infer } from "@zhizhang/core/schema";
import { clipText } from "@zhizhang/core/text";
import { defineTool, type Role, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { ledgerShowCommand } from "../commands/ledger.js";
import {
  evaluateAntiGaming,
  pickRotatedStyles,
  resolveDraftTrack,
  verifyClaimsAgainstSources,
} from "../domain/article-rules.js";
import { createRulesBridge } from "../rules/bridge.js";
import { GENRE_MODE, PASS_SCORE } from "../rules/constants.js";
import { ArticleMetaSchema, listDraftFiles, SourceRecordSchema } from "../storage/articles.js";

const ALL_ROLES: readonly Role[] = [
  "lead",
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
];

const TtReadArgs = obj({
  scope: desc(
    lit("status", "card", "draft", "sources", "source", "feedback", "qa", "diff"),
    "查询范围：status/card/draft/sources/source/feedback/qa/diff",
  ),
  file: desc(opt(str({ min: 1 })), "草稿文件名（scope=draft/diff 可选）"),
  compareFile: desc(opt(str({ min: 1 })), "对照旧草稿文件名（scope=diff 可选）"),
  sourceId: desc(opt(str({ min: 1 })), "来源 ID（scope=source 必填）"),
  maxChars: desc(opt(int({ min: 200, max: 40000 })), "最多返回字数，缺省 8000"),
});

const TtSearchLedgerArgs = obj({
  last: desc(opt(int({ min: 1, max: 50 })), "最近台账条数，缺省 15"),
  line: desc(opt(str({ max: 80 })), "可选内容线过滤（如 资讯线/故事线），用于推荐轮换开头与结尾式"),
});

const TtQualityGateArgs = obj({
  scope: desc(lit("full", "card"), "质检范围：full(正文纯内存QA+证据核验+反刷分)/card(立项卡校验)"),
  text: desc(opt(str({ max: 60_000 })), "待检正文（省略时自动读取最新正稿）"),
  beforeText: desc(opt(str({ max: 60_000 })), "可选修改前正文，用于计算反刷分增量"),
  card: desc(opt(record((v: unknown) => v)), "可选立项卡对象（scope=card 校验）"),
});

async function readMeta(articleDir: string) {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  if (!meta) throw new AppError("input.not_found", `未找到文章：${articleDir}`, { articleDir });
  return meta;
}

async function loadAllSources(articleDir: string) {
  const dir = path.join(articleDir, "sources");
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith(".json")).sort();
  const out: Array<{ id: string; text: string; hash: string }> = [];
  for (const name of names) {
    const rec = await readJson(
      await resolveResourcePathAsync(articleDir, "sources", name),
      SourceRecordSchema,
    );
    if (!rec) continue;
    const text =
      (await readTextIfExists(
        await resolveResourcePathAsync(articleDir, "sources", `${rec.id}.txt`),
      )) ?? "";
    out.push({ id: rec.id, text, hash: rec.hash ?? "" });
  }
  return out;
}

export function toutiaoReadTools(articleDir: string): ToolDefinition[] {
  const toutiaoRoot = path.dirname(articleDir);

  const ttReadTool = defineTool({
    name: "tt_read",
    description:
      "读取头条文章状态、立项卡、草稿正文、已登记来源、作者反馈、质检报告或两版草稿差异。",
    params: TtReadArgs,
    roles: ALL_ROLES,
    readonly: true,
    maxResultChars: 20_000,
    async run(args: Infer<typeof TtReadArgs>) {
      const limit = args.maxChars ?? 8000;
      if (args.scope === "status") {
        const [meta, drafts, delivered] = await Promise.all([
          readMeta(articleDir),
          listDraftFiles(articleDir),
          readTextIfExists(path.join(articleDir, "交稿单.md")).then((t) => t !== undefined),
        ]);
        const recommendedTrack = resolveDraftTrack({
          genre: meta.genre,
          driver: meta.driver,
          line: meta.line,
        });
        return { ...meta, recommendedTrack, drafts: drafts.map((d) => d.file), delivered };
      }
      if (args.scope === "card") {
        const raw = await readTextIfExists(path.join(articleDir, "card.json"));
        if (raw === undefined) throw new AppError("input.not_found", "这篇文章还没有立项卡");
        let recommendedTrack: ReturnType<typeof resolveDraftTrack> | undefined;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (isRecord(parsed)) {
            recommendedTrack = resolveDraftTrack({
              genre: typeof parsed["体裁"] === "string" ? parsed["体裁"] : undefined,
              driver: typeof parsed["主驱动"] === "string" ? parsed["主驱动"] : undefined,
              line: typeof parsed["内容线"] === "string" ? parsed["内容线"] : undefined,
            });
          }
        } catch {
          // 保留原始文本供模型或人工排查损坏 JSON
        }
        return {
          card: clipText(raw, limit).text,
          ...(recommendedTrack ? { recommendedTrack } : {}),
        };
      }
      if (args.scope === "feedback") {
        const text = (await readTextIfExists(path.join(toutiaoRoot, "feedback.md"))) ?? "";
        return { text: clipText(text, limit).text };
      }
      if (args.scope === "qa") {
        const raw =
          (await readTextIfExists(path.join(articleDir, "qa-report.json"))) ??
          (await readTextIfExists(path.join(articleDir, "qa.json")));
        return raw ? { available: true, report: clipText(raw, limit).text } : { available: false };
      }
      if (args.scope === "sources") {
        const dir = path.join(articleDir, "sources");
        const names = (await fs.readdir(dir).catch(() => []))
          .filter((n) => n.endsWith(".json"))
          .sort();
        const sources = [];
        for (const name of names) {
          const parsed = await readJson(
            await resolveResourcePathAsync(articleDir, "sources", name),
            SourceRecordSchema,
          );
          if (parsed) sources.push(parsed);
        }
        return { sources };
      }
      if (args.scope === "source") {
        const id = args.sourceId?.trim();
        if (!id)
          throw new AppError("input.invalid", "scope=source 需要 sourceId", { field: "sourceId" });
        const text = await readTextIfExists(
          await resolveResourcePathAsync(articleDir, "sources", `${id}.txt`),
        );
        if (text === undefined)
          throw new AppError("input.not_found", `未找到来源：${id}`, { sourceId: id });
        const body = clipText(text, limit);
        return { sourceId: id, text: body.text, truncated: body.truncated };
      }
      const drafts = await listDraftFiles(articleDir);
      if (args.scope === "draft") {
        const file = args.file ?? drafts[0]?.file;
        if (!file) throw new AppError("input.not_found", "这篇文章还没有草稿");
        const text = await readTextIfExists(
          await resolveResourcePathAsync(articleDir, "drafts", file),
        );
        if (text === undefined)
          throw new AppError("input.not_found", `未找到草稿：${file}`, { file });
        const body = clipText(text, limit);
        return { file, text: body.text, truncated: body.truncated };
      }
      const toFile = args.file ?? drafts[0]?.file;
      const fromFile = args.compareFile ?? drafts[1]?.file;
      if (!toFile) throw new AppError("input.not_found", "这篇文章还没有草稿");
      const toText =
        (await readTextIfExists(await resolveResourcePathAsync(articleDir, "drafts", toFile))) ??
        "";
      const fromText = fromFile
        ? ((await readTextIfExists(
            await resolveResourcePathAsync(articleDir, "drafts", fromFile),
          )) ?? "")
        : "";
      const fromSet = new Set(
        fromText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
      );
      const toParas = toText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const toSet = new Set(toParas);
      const fromParas = fromText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        fromFile: fromFile ?? null,
        toFile,
        addedCount: toParas.filter((p) => !fromSet.has(p)).length,
        removedCount: fromParas.filter((p) => !toSet.has(p)).length,
      };
    },
  });

  const ttSearchLedgerTool = defineTool({
    name: "tt_search_ledger",
    description: "查询头条发稿台账最近记录，并依据同内容线历史自动推荐轮换开头式与结尾式。",
    params: TtSearchLedgerArgs,
    roles: ALL_ROLES,
    readonly: true,
    async run(args: Infer<typeof TtSearchLedgerArgs>, ctx: ToolCtx) {
      const ledgerPath = path.join(toutiaoRoot, "ledger.csv");
      const bridge = createRulesBridge({ lock: ctx.lock });
      const [shown, styles] = await Promise.all([
        ledgerShowCommand({ ledgerPath, last: args.last ?? 15 }),
        bridge.styles(),
      ]);
      const line = args.line?.trim() || "资讯线";
      const sameLine = shown.rows.filter((r) => (r["内容线"] || "资讯线") === line);
      const lineStyles = styles.byLine[line];
      const recommended = pickRotatedStyles(
        sameLine.map((r) => r["开头式"] ?? "").filter(Boolean),
        sameLine.map((r) => r["结尾式"] ?? "").filter(Boolean),
        lineStyles?.openings.length ? lineStyles.openings : styles.allOpenings,
        lineStyles?.endings.length ? lineStyles.endings : styles.allEndings,
      );
      return {
        line,
        totalRows: shown.rows.length,
        rows: shown.rows,
        recommendedOpening: recommended.openingStyle,
        recommendedEnding: recommended.endingStyle,
      };
    },
  });

  const ttQualityGateTool = defineTool({
    name: "tt_quality_gate",
    description: `零模型成本运行头条纯 TS 规则引擎：校验立项卡或纯内存执行文章 QA（≥${PASS_SCORE} 分且零硬闸）、逐字来源证据核验与反刷分监测。`,
    params: TtQualityGateArgs,
    roles: ALL_ROLES,
    readonly: true,
    async run(args: Infer<typeof TtQualityGateArgs>, ctx: ToolCtx) {
      const bridge = createRulesBridge({ lock: ctx.lock });
      if (args.scope === "card") {
        let cardData: Record<string, unknown> | undefined = args.card;
        if (!cardData) {
          const raw = await readTextIfExists(path.join(articleDir, "card.json"));
          if (raw) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(raw);
            } catch {
              throw new AppError("storage.format_unsupported", "立项卡 card.json 格式损坏");
            }
            if (isRecord(parsed)) cardData = parsed;
          }
        }
        if (!cardData) throw new AppError("input.not_found", "缺少可校验的立项卡");
        return bridge.checkCardData(cardData);
      }

      let draftText = args.text?.trim() ?? "";
      if (!draftText) {
        const drafts = await listDraftFiles(articleDir);
        const latest = drafts[0]?.file;
        if (!latest) throw new AppError("input.not_found", "缺少可质检的草稿正文");
        draftText =
          (await readTextIfExists(await resolveResourcePathAsync(articleDir, "drafts", latest))) ??
          "";
      }
      const [meta, sources, limits, cardExists] = await Promise.all([
        readMeta(articleDir),
        loadAllSources(articleDir),
        bridge.limits(),
        readTextIfExists(path.join(articleDir, "card.json")).then((r) => r !== undefined),
      ]);
      const resolvedMode = GENRE_MODE[meta.genre] ?? "long";
      const qa = await bridge.qa({
        text: draftText,
        ...(cardExists ? { card: path.join(articleDir, "card.json") } : {}),
        ledger: path.join(toutiaoRoot, "ledger.csv"),
        mode: resolvedMode,
        articleId: meta.id,
      });
      const claims = verifyClaimsAgainstSources(draftText, sources);
      const antigaming = args.beforeText
        ? evaluateAntiGaming(args.beforeText, draftText)
        : undefined;
      return {
        passScore: limits.pass_score,
        titleMax: limits.title_max,
        qa,
        claims: {
          total: claims.claims.length,
          located: claims.locatedCount,
          unlocated: claims.unlocatedCount,
          note: "仅定位原文。主体、时间、范围及因果关系仍需作者核对。",
          locatedSamples: claims.claims.filter((c) => c.status === "located").slice(0, 10),
          unlocatedSamples: claims.claims.filter((c) => c.status !== "located").slice(0, 10),
        },
        ...(antigaming ? { antigaming } : {}),
      };
    },
  });

  return [ttReadTool, ttSearchLedgerTool, ttQualityGateTool].map((t): ToolDefinition => t);
}
