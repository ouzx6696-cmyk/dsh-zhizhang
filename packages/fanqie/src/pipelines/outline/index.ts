/**
 * 按卷/幕滚动生成后续章纲流水线（fanqie.outline）：
 * 仅针对指定卷与幕续写未规划或待扩充的章纲提案，隔离存放在 plan/proposals/<runId>/，
 * 经作者确认后原子合并写入 plan/outline.json，不覆盖其余章节已有章纲。
 */
import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, readJson, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { estimateTokensRaw } from "@zhizhang/core/model";
import {
  buildDeliveryMarker,
  definePipeline,
  isAlreadyDelivered,
  type ContextPacket,
  type DeliveryReceipt,
  type PipelineDefinition,
  type StageSpec,
} from "@zhizhang/core/pipeline";
import { arr, int, obj, opt, parseModelJson, str, type Infer } from "@zhizhang/core/schema";
import { createBibleStore } from "../../bible/store.js";
import { readWorkPlan, saveWorkPlan } from "../../commands/plan.js";
import {
  BookOutlineSchema,
  ChapterOutlineSchema,
  type BookOutlineOutput,
  type ChapterOutlineItem,
} from "../book/schemas.js";

export const OutlinePipelineReq = obj({
  volume: int({ min: 1 }),
  actId: opt(str({ min: 1, max: 60 })),
  startChapter: opt(int({ min: 1 })),
  count: opt(int({ min: 1, max: 30 })),
  note: opt(str({ max: 2000 })),
});

export type OutlineReq = Infer<typeof OutlinePipelineReq>;

export interface ActOutlineResult {
  volume: number;
  actId?: string;
  startChapter: number;
  count: number;
  chapters: ChapterOutlineItem[];
}

export interface OutlinePipelineState extends Record<string, unknown> {
  startChapter?: number;
  count?: number;
  volumeTitle?: string;
  actTitle?: string;
  result?: ActOutlineResult;
}

const rollOutlineStage: StageSpec<
  {
    volume: number;
    actId?: string;
    startChapter: number;
    endChapter: number;
    count: number;
    note?: string;
  },
  BookOutlineOutput,
  OutlineReq,
  OutlinePipelineState
> = {
  id: "roll-outline",
  title: "按幕滚动生成章纲",
  role: "planner",
  method: { stage: "fanqie.book.outline" },
  input: (ctx) => {
    const startChapter = ctx.state.startChapter ?? ctx.request.startChapter ?? 1;
    const count = ctx.state.count ?? ctx.request.count ?? 8;
    return {
      volume: ctx.request.volume,
      ...(ctx.request.actId ? { actId: ctx.request.actId } : {}),
      startChapter,
      endChapter: startChapter + count - 1,
      count,
      ...(ctx.request.note ? { note: ctx.request.note } : {}),
    };
  },
  shape:
    'JSON 格式：{"chapters":[{"position":11,"volume":1,"actId":"v1-a2","title":"章名","synopsis":"梗概","conflict":"冲突","hook":"章末钩子","emotionBeat":"情绪节拍","involvedEntities":["出场实体"],"payoffThreads":["关联伏笔"]}]}',
  format: "json",
  parse: (raw) => parseModelJson(raw, BookOutlineSchema, "outline.roll"),
};

function proposalFileOf(workPath: string, runId: string): string {
  return path.join(workPath, "plan", "proposals", runId, "act-outline.json");
}

function markerFileOf(workPath: string, runId: string): string {
  return path.join(workPath, "plan", "proposals", runId, "marker.json");
}

export function mergeChapterOutlines(
  existing: readonly ChapterOutlineItem[],
  incoming: readonly ChapterOutlineItem[],
  defaults: { volume: number; actId?: string },
): ChapterOutlineItem[] {
  const map = new Map<number, ChapterOutlineItem>();
  for (const item of existing) {
    map.set(item.position, item);
  }
  for (const item of incoming) {
    map.set(item.position, {
      ...item,
      volume: item.volume ?? defaults.volume,
      ...(item.actId || defaults.actId ? { actId: item.actId ?? defaults.actId } : {}),
    });
  }
  return [...map.values()].sort((a, b) => a.position - b.position);
}

export const outlinePipeline: PipelineDefinition<
  OutlineReq,
  ActOutlineResult,
  OutlinePipelineState
> = definePipeline<OutlineReq, ActOutlineResult, OutlinePipelineState>({
  kind: "fanqie.outline",
  request: OutlinePipelineReq,
  async context(target, req, env) {
    const clock = env.clock ?? systemClock;
    const lock = env.lock ?? createLockService(clock);
    return {
      runId: `outline-${clock.now()}`,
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
    const req = ctx.request;
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleStore = createBibleStore(lock, clock);

    const prepared = await runner.local("prepare", async () => {
      const [plan, bible] = await Promise.all([
        readWorkPlan(ctx.target.path),
        bibleStore.read(ctx.target.path),
      ]);
      const volume = plan.volumes.find((v) => v.volume === req.volume);
      if (!volume) {
        throw new AppError("input.not_found", `未找到第 ${req.volume} 卷结构`, {
          volume: req.volume,
        });
      }
      const act = req.actId ? volume.acts.find((a) => a.id === req.actId) : undefined;
      if (req.actId && !act) {
        throw new AppError("input.not_found", `第 ${req.volume} 卷中未找到指定幕：${req.actId}`, {
          volume: req.volume,
          actId: req.actId,
        });
      }
      const rangeStart = act ? act.startChapter : volume.startChapter;
      const rangeEnd = act ? act.endChapter : volume.endChapter;
      const plannedInRange = plan.outlines
        .filter((o) => o.position >= rangeStart && o.position <= rangeEnd)
        .map((o) => o.position);
      const maxPlanned = plannedInRange.length > 0 ? Math.max(...plannedInRange) : rangeStart - 1;
      if (req.startChapter === undefined && maxPlanned >= rangeEnd) {
        throw new AppError(
          "input.invalid",
          `当前范围第 ${rangeStart}-${rangeEnd} 章已全部规划完毕`,
          { rangeStart, rangeEnd },
        );
      }
      const startChapter = req.startChapter ?? maxPlanned + 1;
      if (startChapter < rangeStart || startChapter > rangeEnd) {
        throw new AppError(
          "input.invalid",
          `起始章号第 ${startChapter} 章超出当前范围 [${rangeStart}, ${rangeEnd}]`,
          { startChapter, rangeStart, rangeEnd },
        );
      }
      const remaining = Math.max(1, rangeEnd - startChapter + 1);
      const count = Math.min(req.count ?? Math.min(remaining, 10), remaining, 30);

      const view = bibleStore.asOf(bible, Math.max(1, startChapter - 1));
      const prevOutlines = plan.outlines
        .filter((o) => o.position < startChapter)
        .sort((a, b) => a.position - b.position)
        .slice(-5)
        .map((o) => `第${o.position}章「${o.title}」：${o.synopsis}（钩子：${o.hook}）`);
      const recentSummaries = bible.chapters
        .filter((c) => c.position < startChapter)
        .sort((a, b) => a.position - b.position)
        .slice(-6)
        .map((c) => `第${c.position}章：${c.summary}`);
      const openThreads = view.threads.map(
        (t) =>
          `- ${t.title}（第${t.opened}章埋设${t.plannedPayoff ? `，计划第${t.plannedPayoff}章兑现` : ""}）`,
      );
      const coreLines = [
        plan.card ? `书名：${plan.card.title}｜题材：${plan.card.genre}` : "",
        plan.foundation ? `主线冲突：${plan.foundation.coreConflict}` : "",
        `当前卷：第${volume.volume}卷「${volume.title}」（第${volume.startChapter}-${volume.endChapter}章）：${volume.summary}`,
        volume.entryCondition ? `入卷条件：${volume.entryCondition}` : "",
        act
          ? `目标幕：${act.title}（${act.id}，第${act.startChapter}-${act.endChapter}章）｜目标：${act.goal}${act.escalation ? `｜升级：${act.escalation}` : ""}${act.climax ? `｜高潮：${act.climax}` : ""}`
          : "",
      ].filter(Boolean);

      const dynamicLines = [
        recentSummaries.length ? `【近期已写摘要】\n${recentSummaries.join("\n")}` : "",
        prevOutlines.length ? `【紧邻前序章纲】\n${prevOutlines.join("\n")}` : "",
        openThreads.length ? `【待推进/待回收伏笔】\n${openThreads.join("\n")}` : "",
        `【生成要求】请从第 ${startChapter} 章起连续生成 ${count} 章细纲（position 必须严格从 ${startChapter} 递增至 ${startChapter + count - 1}），严禁重复已有前序事件。`,
      ].filter(Boolean);

      const prefixText = coreLines.join("\n");
      const suffixText = dynamicLines.join("\n\n");
      const prefixTokens = estimateTokensRaw(prefixText);
      const suffixTokens = estimateTokensRaw(suffixText);
      const packet: ContextPacket = {
        prefix: [
          {
            id: "outline-static-anchor",
            layer: 6,
            text: prefixText,
            required: true,
            tokens: prefixTokens,
            reason: "卷与幕核心结构锚点",
            source: { kind: "plan", ref: `v${volume.volume}${act ? `:${act.id}` : ""}` },
          },
        ],
        suffix: [
          {
            id: "outline-rolling-context",
            layer: 0,
            text: suffixText,
            required: true,
            tokens: suffixTokens,
            reason: "前序进度与滚动章纲任务",
            source: { kind: "outline", ref: `pos:${startChapter}` },
          },
        ],
        omitted: [],
        estimate: prefixTokens + suffixTokens,
      };

      return {
        startChapter,
        count,
        rangeStart,
        rangeEnd,
        volumeTitle: volume.title,
        actTitle: act?.title,
        packet,
      };
    });

    ctx.state.startChapter = prepared.startChapter;
    ctx.state.count = prepared.count;
    ctx.state.volumeTitle = prepared.volumeTitle;
    ctx.state.actTitle = prepared.actTitle;

    const generated = await runner.stage(rollOutlineStage, prepared.packet);
    const seenPositions = new Set<number>();
    const normalizedChapters = generated.chapters
      .map((ch) => {
        if (ch.position < prepared.rangeStart || ch.position > prepared.rangeEnd) {
          throw new AppError(
            "model.output_invalid",
            `生成章纲第 ${ch.position} 章超出当前范围 [${prepared.rangeStart}, ${prepared.rangeEnd}]`,
            { position: ch.position },
          );
        }
        if (seenPositions.has(ch.position)) {
          throw new AppError("model.output_invalid", `生成章纲存在重复章号：第 ${ch.position} 章`, {
            position: ch.position,
          });
        }
        seenPositions.add(ch.position);
        return {
          ...ch,
          volume: ch.volume ?? req.volume,
          ...(ch.actId || req.actId ? { actId: ch.actId ?? req.actId } : {}),
        };
      })
      .sort((a, b) => a.position - b.position);

    const result: ActOutlineResult = {
      volume: req.volume,
      ...(req.actId ? { actId: req.actId } : {}),
      startChapter: prepared.startChapter,
      count: normalizedChapters.length,
      chapters: normalizedChapters,
    };
    ctx.state.result = result;
    return result;
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const file = proposalFileOf(ctx.target.path, ctx.runId);
    const marker = markerFileOf(ctx.target.path, ctx.runId);
    const payload = JSON.stringify(res.chapters, null, 2);
    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(payload),
        summary: "已幂等交付滚动章纲提案",
      };
    }
    await atomicWrite(file, payload);
    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, payload));
    const scope = ctx.state.actTitle
      ? `第${res.volume}卷·${ctx.state.actTitle}`
      : `第${res.volume}卷`;
    return {
      runId: ctx.runId,
      deliveredPaths: [file],
      contentHash: sha256(payload),
      summary: `已为「${scope}」生成第 ${res.startChapter}–${res.startChapter + Math.max(0, res.count - 1)} 章纲提案（共 ${res.count} 章，待作者确认合并）`,
    };
  },
  async recover(record, ctx) {
    const marker = markerFileOf(ctx.target.path, record.id);
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
  async apply(record, choice, ctx) {
    if (choice === "reject") return;
    const runId = record.id || ctx.runId;
    const chapters =
      ctx.state.result?.chapters ??
      (await readJson(proposalFileOf(ctx.target.path, runId), arr(ChapterOutlineSchema)).catch(
        () => undefined,
      ));
    if (!chapters || chapters.length === 0) {
      throw new AppError("input.invalid", "缺少可合并的滚动章纲提案", { runId });
    }
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    await lock.write({ kind: "work", path: ctx.target.path }, async () => {
      const plan = await readWorkPlan(ctx.target.path);
      const merged = mergeChapterOutlines(plan.outlines, chapters, {
        volume: ctx.request.volume,
        actId: ctx.request.actId,
      });
      await saveWorkPlan(ctx.target.path, { outlines: merged }, lock, clock);
    });
  },
});
