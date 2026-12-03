/**
 * 头条写作助手工具：读文章状态/立项卡/草稿/来源/台账/方法 + 发起文章流水线 / 打开文章视图。
 * 不提供任何写草稿、写交稿单或改状态的工具。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { resolveResourcePathAsync, readJson, readTextIfExists } from "@zhizhang/core/fs";
import { createReadMethodTool } from "@zhizhang/core/methods";
import type { ModeTarget } from "@zhizhang/core/pipeline";
import { desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { clipText } from "@zhizhang/core/text";
import {
  assertWorkspaceWritable,
  defineTool,
  type Role,
  type ToolCtx,
  type ToolDefinition,
} from "@zhizhang/core/tool";
import { ledgerShowCommand } from "../commands/ledger.js";
import { ArticleMetaSchema, listDraftFiles, SourceRecordSchema } from "../storage/articles.js";

const DEFAULT_MAX_CHARS = 6000;

const TOUTIAO_STAGE_ALIASES: Record<string, string> = {
  plan: "toutiao.article.plan",
  card: "toutiao.article.plan",
  title: "toutiao.article.plan",
  draft: "toutiao.article.draft",
  polish: "toutiao.article.polish",
  review: "toutiao.article.polish",
  qa: "toutiao.article.polish",
  deliver: "toutiao.article.deliver",
};

async function readMeta(articleDir: string) {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  if (!meta) throw new AppError("input.not_found", `未找到文章：${articleDir}`, { articleDir });
  return meta;
}

const NoArgs = obj({});
const DraftArgs = obj({
  file: desc(opt(str({ min: 1 })), "草稿文件名，例如 rev-001.md；省略取最新一版"),
  maxChars: desc(opt(int({ min: 200, max: 40000 })), "最多返回的字数，缺省 6000"),
});
const SourceArgs = obj({
  sourceId: desc(str({ min: 1 }), "来源 id"),
  maxChars: desc(opt(int({ min: 200, max: 40000 })), "最多返回的字数"),
});
const LedgerArgs = obj({
  last: desc(opt(int({ min: 1, max: 50 })), "最近几行，缺省 10"),
});
const StartArgs = obj({
  note: desc(opt(str({ max: 2000 })), "作者要求"),
  line: desc(opt(str({ max: 200 })), "内容线"),
  draftCount: desc(opt(int({ min: 1, max: 5 })), "起稿份数 1–5"),
});
const DiffDraftsArgs = obj({
  fromFile: desc(opt(str({ min: 1 })), "较早草稿文件名；省略取次新版"),
  toFile: desc(opt(str({ min: 1 })), "较新草稿文件名；省略取最新版"),
});
const OpenArgs = obj({
  view: desc(lit("draft", "card", "delivery", "sources"), "打开的视图"),
});
const ProposeSourceArgs = obj({
  sourceId: desc(opt(str({ min: 1, max: 60 })), "来源 ID（仅字母数字连字符），省略时自动生成"),
  title: desc(str({ min: 1, max: 120 }), "来源简短标题或摘要说明"),
  kind: desc(opt(lit("paste", "file", "classic")), "来源类型，默认 paste"),
  content: desc(str({ min: 1, max: 200_000 }), "待登记的来源原文内容"),
});

export function toutiaoAssistantTools(role: Role, target: ModeTarget): ToolDefinition[] {
  if (role !== "assistant") return [];
  const articleDir = target.path;
  const toutiaoRoot = path.dirname(articleDir);

  const statusTool = defineTool({
    name: "toutiao_article_status",
    description: "读取文章元数据：状态、体裁、主驱动、选定标题、状态历史与已有草稿列表。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run() {
      const meta = await readMeta(articleDir);
      const drafts = await listDraftFiles(articleDir);
      const delivered = (await readTextIfExists(path.join(articleDir, "交稿单.md"))) !== undefined;
      return {
        id: meta.id,
        status: meta.status,
        genre: meta.genre,
        driver: meta.driver,
        chosenTitle: meta.chosenTitle ?? null,
        rulesVersion: meta.rulesVersion,
        history: meta.history,
        drafts: drafts.map((d) => d.file),
        delivered,
      };
    },
  });

  const cardTool = defineTool({
    name: "toutiao_read_card",
    description: "读取文章立项卡（主问题、核心事实、读者、体裁、内容线、主驱动等）。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run() {
      const raw = await readTextIfExists(path.join(articleDir, "card.json"));
      if (raw === undefined) throw new AppError("input.not_found", "这篇文章还没有立项卡");
      return { card: clipText(raw, 8000).text };
    },
  });

  const draftTool = defineTool({
    name: "toutiao_read_draft",
    description: "只读读取文章草稿（缺省为最新一版），或指定草稿文件名。",
    params: DraftArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof DraftArgs>) {
      const drafts = await listDraftFiles(articleDir);
      const file = args.file ?? drafts[0]?.file;
      if (!file) {
        throw new AppError("input.not_found", "这篇文章还没有草稿");
      }
      const text = await readTextIfExists(
        await resolveResourcePathAsync(articleDir, "drafts", file),
      );
      if (text === undefined)
        throw new AppError("input.not_found", `未找到草稿：${file}`, { file });
      const body = clipText(text, args.maxChars ?? DEFAULT_MAX_CHARS);
      return { file, text: body.text, truncated: body.truncated };
    },
  });

  const sourcesTool = defineTool({
    name: "toutiao_list_sources",
    description: "列出文章已登记的来源（id、类型、哈希、登记时间）。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run() {
      const dir = path.join(articleDir, "sources");
      const names = (await fs.readdir(dir).catch(() => []))
        .filter((n) => n.endsWith(".json"))
        .sort();
      const sources = [];
      for (const name of names) {
        const filePath = await resolveResourcePathAsync(articleDir, "sources", name);
        const parsed = await readJson(filePath, SourceRecordSchema);
        if (parsed) sources.push(parsed);
      }
      return { sources };
    },
  });

  const readSourceTool = defineTool({
    name: "toutiao_read_source",
    description: "只读读取一条来源的正文快照。",
    params: SourceArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof SourceArgs>) {
      const text = await readTextIfExists(
        await resolveResourcePathAsync(articleDir, "sources", `${args.sourceId}.txt`),
      );
      if (text === undefined) {
        throw new AppError("input.not_found", `未找到来源：${args.sourceId}`, {
          sourceId: args.sourceId,
        });
      }
      const body = clipText(text, args.maxChars ?? DEFAULT_MAX_CHARS);
      return { sourceId: args.sourceId, text: body.text, truncated: body.truncated };
    },
  });

  const ledgerTool = defineTool({
    name: "toutiao_read_ledger",
    description: "读取发稿台账最近若干行（标题、母体、开头式、结尾式、状态），用于避免重复。",
    params: LedgerArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof LedgerArgs>) {
      return ledgerShowCommand({
        ledgerPath: path.join(toutiaoRoot, "ledger.csv"),
        last: args.last ?? 10,
      });
    },
  });

  const feedbackTool = defineTool({
    name: "toutiao_read_feedback",
    description: "读取作者积累的改稿反馈（头条/feedback.md）。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run() {
      const text = (await readTextIfExists(path.join(toutiaoRoot, "feedback.md"))) ?? "";
      return { text: clipText(text, 6000).text };
    },
  });

  const methodTool = createReadMethodTool({
    name: "toutiao_read_method",
    description:
      "查阅当前方法方案中某个阶段取用的方法原文（例如 plan、card、title、draft、polish、review、qa、deliver）。",
    mode: "toutiao",
    stageDescription: "阶段 id 或简称（plan/card/title/draft/polish/review/qa/deliver）",
    stageAliases: TOUTIAO_STAGE_ALIASES,
    async resolveProfileId(ctx) {
      if (ctx.profileRoots?.userDir) {
        const raw = await readTextIfExists(
          path.join(ctx.profileRoots.userDir, "toutiao", "active.json"),
        );
        if (raw) {
          try {
            const parsed: unknown = JSON.parse(raw);
            const profile =
              typeof parsed === "object" && parsed !== null
                ? Reflect.get(parsed, "profile")
                : undefined;
            if (typeof profile === "string" && profile.trim()) return profile.trim();
          } catch {
            // fallback to env/default
          }
        }
      }
      return process.env.ZHIZHANG_TOUTIAO_PROFILE_ID?.trim() || "default";
    },
  });

  const startTool = defineTool({
    name: "toutiao_start_article",
    description:
      "发起头条文章流水线（来源→立项卡→标题→蓝图→成稿→事实链→红笔→精修→质检），草稿只增不改，交稿须作者验收。",
    params: StartArgs,
    roles: ["assistant"],
    async run(args: Infer<typeof StartArgs>, ctx: ToolCtx) {
      assertWorkspaceWritable(ctx.readonly);
      if (!ctx.host) throw new AppError("gate.denied", "当前会话不能发起流水线");
      const meta = await readMeta(articleDir);
      return ctx.host.startPipeline("toutiao.article", {
        articleId: meta.id,
        genre: meta.genre,
        driver: meta.driver,
        ...(args.note ? { note: args.note } : {}),
        ...(args.line ? { line: args.line } : {}),
        ...(args.draftCount ? { draftCount: args.draftCount } : {}),
      });
    },
  });

  const openTool = defineTool({
    name: "toutiao_open_article",
    description: "在中栏打开文章的草稿、立项卡、交稿单或来源视图。",
    params: OpenArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof OpenArgs>, ctx: ToolCtx) {
      if (!ctx.host) throw new AppError("gate.denied", "当前会话不能切换视图");
      const meta = await readMeta(articleDir);
      ctx.host.navigate({ article: meta.id, view: args.view });
      return { opened: true };
    },
  });

  const qaReportTool = defineTool({
    name: "toutiao_read_qa_report",
    description: "只读读取文章最近一次质检报告明细（总分、各维度扣分与硬闸项）。",
    params: NoArgs,
    roles: ["assistant"],
    readonly: true,
    async run() {
      const qaRaw =
        (await readTextIfExists(path.join(articleDir, "qa-report.json"))) ??
        (await readTextIfExists(path.join(articleDir, "qa.json")));
      if (qaRaw === undefined) {
        return { available: false, summary: "尚未生成质检报告" };
      }
      return { available: true, report: clipText(qaRaw, 6000).text };
    },
  });

  const diffDraftsTool = defineTool({
    name: "toutiao_diff_drafts",
    description: "对比两版草稿的段落级改动概览，便于定位精修变化。",
    params: DiffDraftsArgs,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof DiffDraftsArgs>) {
      const drafts = await listDraftFiles(articleDir);
      const toFile = args.toFile ?? drafts[0]?.file;
      const fromFile = args.fromFile ?? drafts[1]?.file;
      if (!toFile) throw new AppError("input.not_found", "这篇文章还没有草稿");
      const toText = await readTextIfExists(
        await resolveResourcePathAsync(articleDir, "drafts", toFile),
      );
      if (toText === undefined) {
        throw new AppError("input.not_found", `未找到草稿：${toFile}`, { file: toFile });
      }
      let fromText = "";
      if (fromFile) {
        const readFrom = await readTextIfExists(
          await resolveResourcePathAsync(articleDir, "drafts", fromFile),
        );
        if (readFrom === undefined) {
          throw new AppError("input.not_found", `未找到对照草稿：${fromFile}`, { file: fromFile });
        }
        fromText = readFrom;
      }
      const fromParas = fromText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const toParas = toText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const fromSet = new Set(fromParas);
      const toSet = new Set(toParas);
      const added = toParas.filter((p) => !fromSet.has(p));
      const removed = fromParas.filter((p) => !toSet.has(p));
      return {
        fromFile: fromFile ?? null,
        toFile,
        addedCount: added.length,
        removedCount: removed.length,
        addedSamples: added.slice(0, 5).map((p) => p.slice(0, 120)),
        removedSamples: removed.slice(0, 5).map((p) => p.slice(0, 120)),
      };
    },
  });

  const proposeSourceTool = defineTool({
    name: "toutiao_propose_source",
    description: "生成头条来源登记提案卡（不直接写盘），待作者点击确认后自动调用来源登记命令保存。",
    params: ProposeSourceArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeSourceArgs>) {
      const kind = args.kind ?? "paste";
      const sourceId = args.sourceId?.trim() || `src-${crypto.randomUUID().slice(0, 8)}`;
      const preview =
        args.content.trim().length > 160
          ? `${args.content.trim().slice(0, 160)}…`
          : args.content.trim();
      return {
        proposal: {
          id: `prop-${crypto.randomUUID().slice(0, 12)}`,
          kind: "toutiao.source",
          title: `登记来源：${args.title.trim()}`,
          summary: `${sourceId} · ${args.content.trim().length} 字`,
          fields: [
            { label: "来源编号", value: sourceId },
            { label: "类型", value: kind },
            { label: "内容摘要", value: preview },
          ],
          payload: {
            sourceId,
            kind,
            content: args.content.trim(),
          },
        },
      };
    },
  });

  const tools = [
    statusTool,
    cardTool,
    draftTool,
    sourcesTool,
    readSourceTool,
    ledgerTool,
    feedbackTool,
    methodTool,
    qaReportTool,
    diffDraftsTool,
    startTool,
    openTool,
    proposeSourceTool,
  ];
  return tools.map((tool): ToolDefinition => tool);
}
