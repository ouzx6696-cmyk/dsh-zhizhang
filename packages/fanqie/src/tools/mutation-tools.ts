/**
 * 番茄长篇统一高权提案工具（1 个，readonly: true, hostOnly: true）：
 * propose_mutation — 收敛全部正式真源变更提案（批量设定/大纲、建章、作品设置、规划晋升、审读入库、定稿、合章、绑定与保存技法卡）。
 * 绝不静默写盘，由聊天流渲染结构化 ProposalCard 交由作者一键确认后经单源命令落盘。
 */
import { WritingProfileSchema, describeWritingProfile } from "../domain/writing-profile.js";
import crypto from "node:crypto";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type ToolCtx, type ToolDefinition } from "@zhizhang/core/tool";
import { describeOpConflict, detectOpConflict } from "../bible/audit.js";
import { readChapter } from "../commands/chapter.js";
import { inspectPlanProposal, planRevision } from "../commands/plan-version.js";
import { readBible } from "../commands/bible.js";
import { TechniqueCardSchema } from "../domain/dissect.js";
import { chapterPositionFromId } from "../domain/chapter.js";
import { ChapterOutlineSchema } from "../domain/plan-schemas.js";
import { WORK_SCALES } from "../storage/work.js";
import { BibleEntryInput, buildBibleOpsFromEntries } from "./mutation-bible.js";
import { buildChapterMutationProposal } from "./mutation-chapter.js";

const ProposeMutationArgs = obj({
  kind: desc(
    lit(
      "bible.upsert",
      "outline.upsert",
      "chapter.create",
      "work.settings",
      "plan.promote",
      "chapter.review",
      "chapter.finalize",
      "chapter.merge",
      "library.bind",
      "library.save",
    ),
    "正式真源变更类型",
  ),
  title: desc(opt(str({ min: 1, max: 120 })), "提案标题，可省略自动生成"),
  bibleEntries: desc(
    opt(arr(BibleEntryInput, { max: 20 })),
    "kind=bible.upsert 时的批量设定集条目（entity/thread/state/knowledge/rollup/hot_state/voice_sample）；voice_sample 必须提供 chapterId，原句须已存在于该章已保存正文",
  ),
  outlines: desc(opt(arr(ChapterOutlineSchema, { max: 30 })), "kind=outline.upsert 时的批量章纲"),
  chapterId: desc(
    opt(str({ min: 1, max: 40 })),
    "kind=chapter.create/chapter.review/chapter.finalize 时的章节 ID",
  ),
  chapterTitle: desc(
    opt(str({ min: 1, max: 120 })),
    "kind=chapter.create/chapter.merge 时的章节标题",
  ),
  reviewVerdict: desc(
    opt(lit("pass", "revise", "reject")),
    "kind=chapter.review 时的审读结论（pass/revise/reject）",
  ),
  reviewQuotes: desc(
    opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
    "kind=chapter.review 时的关键红笔批注或引文摘要",
  ),
  proposalId: desc(opt(str({ min: 1, max: 60 })), "kind=plan.promote 时的 plan_stage 提案 ID"),
  sourceChapterIds: desc(
    opt(arr(str({ min: 1 }), { max: 10 })),
    "kind=chapter.merge 时的源章节 ID 列表（至少 2 章）",
  ),
  renumberSubsequent: desc(opt(bool), "kind=chapter.merge 时是否顺延重排后续章号"),
  sourceId: desc(opt(str({ min: 1 })), "kind=library.bind/library.save 时的拆书源 ID"),
  cardIds: desc(opt(arr(str({ min: 1 }), { max: 20 })), "kind=library.bind 时的技法卡 ID 列表"),
  cards: desc(
    opt(arr(TechniqueCardSchema, { max: 20 })),
    "kind=library.save 时待写入拆书库的技法卡列表",
  ),
  bindScope: desc(opt(lit("work", "chapter")), "kind=library.bind 时的绑定范围"),
  targetWords: desc(opt(int({ min: 500, max: 20000 })), "kind=work.settings 每章目标字数"),
  publishedThrough: desc(
    opt(str({ max: 60 })),
    "kind=work.settings 已公开发布至的章节 ID（如 ch-030，用于合章硬件锁与存稿续航）",
  ),
  dailyTargetChars: desc(opt(int({ min: 500, max: 50000 })), "kind=work.settings 日更目标"),
  targetTotalWords: desc(
    opt(int({ min: 1000, max: 20_000_000 })),
    "kind=work.settings 全书目标字数",
  ),
  grade: desc(opt(lit("economy", "standard", "premium")), "kind=work.settings 写作档位"),
  scale: desc(opt(lit(...WORK_SCALES)), "kind=work.settings 作品体量"),
  writing: desc(
    opt(WritingProfileSchema),
    "kind=work.settings 长期写法，支持局部更新 story、voice、pace、carrier、register、flavor 单维度；chapterLength 传 null 可清除目标章长区间。",
  ),
  stylePack: desc(opt(str({ min: 1, max: 60 })), "kind=work.settings 垂直风格包 ID"),
  synopsis: desc(opt(str({ max: 1000 })), "kind=work.settings 作品简介"),
  tags: desc(opt(arr(str({ min: 1, max: 40 }), { max: 20 })), "kind=work.settings 题材标签"),
});

const PUBLISHED_THROUGH_PATTERN = /^[\w-]+$/;

function makeId(): string {
  return `prop-${crypto.randomUUID().slice(0, 12)}`;
}

export function fanqieMutationTools(work: string): ToolDefinition[] {
  const proposeMutationTool = defineTool({
    name: "propose_mutation",
    description:
      "生成结构化提案确认卡（零直接写盘），支持批量写入设定集、章纲、建章、调整作品设置/风格包、晋升规划、记录审读结论、定稿、安全合章、绑定与保存技法卡。",
    params: ProposeMutationArgs,
    roles: ["lead", "extractor"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeMutationArgs>, ctx: ToolCtx) {
      const now = (ctx.clock ?? systemClock).iso();
      const fields: Array<{ label: string; value: string }> = [];

      if (args.kind === "bible.upsert") {
        const items = args.bibleEntries ?? [];
        if (items.length === 0) {
          throw new AppError("input.invalid", "bible.upsert 至少需要提供 1 条 bibleEntries", {
            field: "bibleEntries",
          });
        }
        const sampleSources = new Map<
          number,
          { chapter: number; revision: string; context: string }
        >();
        for (const [index, entry] of items.entries()) {
          if (entry.entryType !== "voice_sample") continue;
          const chapterId = entry.chapterId?.trim();
          if (!chapterId)
            throw new AppError(
              "input.invalid",
              "收藏原生样段需提供 chapterId，原句须已存在于该章已保存正文",
              { field: "bibleEntries" },
            );
          const position = chapterPositionFromId(chapterId);
          if (!position)
            throw new AppError("input.invalid", "样段来源章节必须具有正文章号", {
              chapterId,
            });
          const doc = await readChapter(work, chapterId);
          const quote = (entry.sample ?? entry.summary ?? "").trim().slice(0, 1200);
          const start = doc.body.indexOf(quote);
          if (start < 0)
            throw new AppError("input.invalid", `样段原句不在章节 ${chapterId} 的已保存正文中`, {
              field: "sample",
              chapterId,
            });
          const context = (
            entry.sampleContext?.trim() ||
            doc.body
              .slice(Math.max(0, start - 80), Math.min(doc.body.length, start + quote.length + 80))
              .trim()
          ).slice(0, 500);
          sampleSources.set(index, { chapter: position, revision: doc.meta.revision, context });
        }
        const built = buildBibleOpsFromEntries(items, now);
        for (const [index, source] of sampleSources) {
          const op = built.ops[index];
          if (op?.type === "style.voice_sample") op.source = source;
        }
        const currentBible = await readBible(work).catch(() => undefined);
        const conflictFields: Array<{ label: string; value: string }> = [];
        if (currentBible) {
          for (let i = 0; i < built.ops.length; i += 1) {
            const conflict = detectOpConflict(currentBible, built.ops[i]);
            if (conflict) {
              const title = built.fields[i]?.label ?? `条目 #${i + 1}`;
              conflictFields.push({
                label: `冲突预警 · ${title}`,
                value: `${describeOpConflict(conflict)}（确认后将留在设定集待决队列，需逐条裁决）`,
              });
            }
          }
        }
        return {
          proposal: {
            id: makeId(),
            kind: "fanqie.bible",
            title: args.title?.trim() || `写入设定集（${built.ops.length} 项）`,
            summary: conflictFields.length
              ? `发现 ${conflictFields.length} 项与现有设定冲突：无冲突项将直接写入，冲突项留待逐条裁决`
              : "确认后合并入设定集（保留已有锁定铁律与声线锚点）",
            fields: [...conflictFields, ...built.fields],
            payload: { ops: built.ops, from: built.from },
          },
        };
      }

      if (args.kind === "outline.upsert") {
        const list = args.outlines ?? [];
        if (list.length === 0) {
          throw new AppError("input.invalid", "outline.upsert 至少需要 1 条章纲", {
            field: "outlines",
          });
        }
        for (const o of list) {
          const scopeBits = [
            o.volume !== undefined ? `卷 ${o.volume}` : "",
            o.actId ? `幕 ${o.actId}` : "",
          ].filter(Boolean);
          const detailBits = [
            o.synopsis,
            o.conflict ? `冲突：${o.conflict}` : "",
            `钩子：${o.hook}`,
            o.promiseChoice ? "选择：" + o.promiseChoice : "",
            o.promiseConsequence ? "代价：" + o.promiseConsequence : "",
            o.deferUntil ? "延期至第" + o.deferUntil + "章" : "",
            o.deferReason ? "缘由：" + o.deferReason : "",
            o.emotionBeat ? `情绪：${o.emotionBeat}` : "",
          ].filter(Boolean);
          fields.push({
            label: `第 ${o.position} 章 · ${o.title}${scopeBits.length ? `（${scopeBits.join(" / ")}）` : ""}`,
            value: detailBits.join("｜"),
          });
        }
        return {
          proposal: {
            id: makeId(),
            kind: "fanqie.outline",
            title: args.title?.trim() || `更新章纲（${list.length} 章）`,
            summary: "确认后合并写入本书章纲",
            fields,
            payload: { outlines: list, baseRevision: await planRevision(work) },
          },
        };
      }

      if (
        args.kind === "chapter.create" ||
        args.kind === "chapter.review" ||
        args.kind === "chapter.finalize" ||
        args.kind === "chapter.merge"
      ) {
        return buildChapterMutationProposal(
          work,
          {
            kind: args.kind,
            title: args.title,
            chapterId: args.chapterId,
            chapterTitle: args.chapterTitle,
            reviewVerdict: args.reviewVerdict,
            reviewQuotes: args.reviewQuotes,
            sourceChapterIds: args.sourceChapterIds,
            renumberSubsequent: args.renumberSubsequent,
          },
          makeId,
        );
      }

      if (args.kind === "plan.promote") {
        const proposalId = args.proposalId?.trim() ?? "";
        if (!proposalId) {
          throw new AppError("input.invalid", "plan.promote 缺少 proposalId", {
            field: "proposalId",
          });
        }
        const { payload, files, revision, baseRevision } = await inspectPlanProposal(
          work,
          proposalId,
        );
        return {
          proposal: {
            id: makeId(),
            kind: "fanqie.plan.promote",
            title: args.title?.trim() || `晋升规划提案（${proposalId}）`,
            summary:
              files.length === 4 ? "替换整套规划并更新设定集" : "仅更新所列规划，章纲按章号合并",
            fields: [
              { label: "提案编号", value: proposalId },
              { label: "展示版", value: revision.slice(0, 12) },
              { label: "正式基线", value: baseRevision.slice(0, 12) },
              { label: "范围", value: files.join(" / ") },
              ...(payload.card
                ? [
                    {
                      label: "书卡",
                      value:
                        payload.card.title +
                        "｜" +
                        (payload.card.readerPromise || payload.card.hook),
                    },
                  ]
                : []),
              ...(payload.outlines ?? []).slice(0, 5).map((row) => ({
                label: "第" + row.position + "章",
                value: row.title + "｜" + row.synopsis.slice(0, 100),
              })),
            ],
            payload: { proposalId, revision, baseRevision, preview: payload },
          },
        };
      }

      if (args.kind === "library.bind") {
        const sourceId = args.sourceId?.trim() ?? "";
        const cardIds = args.cardIds ?? [];
        if (!sourceId || cardIds.length === 0) {
          throw new AppError("input.invalid", "library.bind 需提供 sourceId 与 cardIds");
        }
        const scope = args.bindScope ?? "work";
        return {
          proposal: {
            id: makeId(),
            kind: "fanqie.library.bind",
            title: args.title?.trim() || `绑定技法卡（${cardIds.length} 张）`,
            summary: `来源 ${sourceId}`,
            fields: [
              { label: "技法源", value: sourceId },
              { label: "卡片", value: cardIds.join("、") },
              { label: "绑定范围", value: scope === "chapter" ? "单章（L2）" : "全书（L6）" },
              ...(args.chapterId ? [{ label: "目标章节", value: args.chapterId }] : []),
            ],
            payload: {
              sourceId,
              cardIds,
              scope,
              ...(args.chapterId ? { chapterId: args.chapterId } : {}),
            },
          },
        };
      }

      if (args.kind === "library.save") {
        const sourceId = args.sourceId?.trim() ?? "";
        const cards = args.cards ?? [];
        if (!sourceId || cards.length === 0) {
          throw new AppError("input.invalid", "library.save 需提供 sourceId 与至少 1 张 cards");
        }
        const cardFields = cards.map((c) => ({
          label: `${c.category} · ${c.title}`,
          value: `${c.pattern.slice(0, 100)}${c.pattern.length > 100 ? `…（共 ${c.pattern.length} 字）` : ""}`,
        }));
        return {
          proposal: {
            id: makeId(),
            kind: "fanqie.library.save",
            title: args.title?.trim() || `保存拆书技法卡（共 ${cards.length} 张）`,
            summary: `共 ${cards.length} 张技法卡，写入拆书源 ${sourceId} 并执行逐字引文核验`,
            fields: [
              { label: "拆书源", value: sourceId },
              { label: "卡片总数", value: `共 ${cards.length} 张` },
              ...cardFields,
            ],
            payload: { sourceId, cards },
          },
        };
      }

      if (args.publishedThrough !== undefined) {
        const trimmed = args.publishedThrough.trim();
        if (trimmed.length > 0 && !PUBLISHED_THROUGH_PATTERN.test(trimmed)) {
          throw new AppError(
            "input.invalid",
            "publishedThrough 必须为合法章节编号（如 ch-030）或空字符串表示清除",
            { field: "publishedThrough" },
          );
        }
      }

      const patch: Record<string, unknown> = {};
      const publishedThroughDisplay =
        args.publishedThrough !== undefined
          ? args.publishedThrough.trim() || "清除已发布边界"
          : undefined;
      const settingRows: Array<[string, string, unknown, string?]> = [
        ["targetWords", "每章目标字数", args.targetWords, `${args.targetWords} 字`],
        [
          "publishedThrough",
          "已公开发布至",
          args.publishedThrough !== undefined ? args.publishedThrough.trim() : undefined,
          publishedThroughDisplay,
        ],
        ["dailyTargetChars", "日更目标", args.dailyTargetChars, `${args.dailyTargetChars} 字`],
        ["targetTotalWords", "全书目标字数", args.targetTotalWords, `${args.targetTotalWords} 字`],
        ["grade", "写作档位", args.grade, args.grade],
        ["scale", "作品体量", args.scale, args.scale],
        ["writing", "创作基因", args.writing, describeWritingProfile(args.writing)],
        ["profile", "风格包", args.stylePack, args.stylePack],
        ["synopsis", "简介", args.synopsis, args.synopsis],
        ["tags", "标签", args.tags?.length ? args.tags : undefined, args.tags?.join("、")],
      ];
      for (const [key, label, val, display] of settingRows) {
        if (val !== undefined) {
          fields.push({ label, value: display ?? String(val) });
          patch[key] = val;
        }
      }
      if (fields.length === 0) {
        throw new AppError("input.invalid", "work.settings 至少需要提供 1 项待更新设置");
      }
      return {
        proposal: {
          id: makeId(),
          kind: "fanqie.work.settings",
          title: args.title?.trim() || "更新作品设置",
          summary: `共 ${fields.length} 项变更`,
          fields,
          payload: patch,
        },
      };
    },
  });

  return [proposeMutationTool];
}
