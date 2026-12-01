import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, resolveResourcePath, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { estimateTokensRaw } from "@zhizhang/core/model";
import type {
  ContextBlock,
  ContextPacket,
  DeliveryReceipt,
  PipelineDefinition,
  StageSpec,
} from "@zhizhang/core/pipeline";
import { buildDeliveryMarker, isAlreadyDelivered } from "@zhizhang/core/pipeline";
import { arr, int, obj, opt, parseModelJson, str, type Infer } from "@zhizhang/core/schema";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import { createBibleStore, type ProposeOpMeta } from "../../bible/store.js";
import type { BibleOp, ChapterRecord, PendingItem, Provenance } from "../../bible/types.js";
import { listChapters } from "../../commands/chapter.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../../domain/chapter.js";
import {
  deltaToBibleOp,
  ExtractedDeltaSchema,
  formatBibleDirectory,
  LEDGER_EXTRACT_SHAPE,
  type ExtractedDeltaResult,
} from "./extract.js";
import { buildMilestoneRollupOps } from "./rollup.js";

export const LedgerReq = obj({
  chapterId: str({ min: 1 }),
  position: opt(int({ min: 1 })),
  extraChapterIds: opt(arr(str({ min: 1 }), { max: 20 })),
});

export type LedgerInput = Infer<typeof LedgerReq>;

export interface PlannedBibleProposal {
  ops: BibleOp[];
  metaList: ProposeOpMeta[];
  from: Provenance;
}

export interface LedgerResult {
  chapterId: string;
  position: number;
  extractedCount: number;
  locatedCount: number;
  unlocatedCount: number;
  droppedCount: number;
  opsCount: number;
  pending: PendingItem[];
  proposal?: PlannedBibleProposal;
  chapterSummary?: string;
}

export function createLedgerExtractStage(
  stageId = "extract",
): StageSpec<{ chapterId: string; position: number }, ExtractedDeltaResult> {
  return {
    id: stageId,
    title: "抽取账本增量与章末交接",
    role: "extractor",
    method: { stage: "fanqie.ledger.extract" },
    input: (ctx) => ({
      chapterId: String(ctx.state.chapterId ?? ""),
      position: Number(ctx.state.position ?? 1),
    }),
    shape: LEDGER_EXTRACT_SHAPE,
    format: "json",
    parse: (raw) => parseModelJson(raw, ExtractedDeltaSchema, "ledger.extract"),
  };
}

export const ledgerExtractStage = createLedgerExtractStage("extract");

export const ledgerPipeline: PipelineDefinition<LedgerInput, LedgerResult> = {
  kind: "fanqie.ledger",
  request: LedgerReq,
  async context(target, req, env) {
    const clock = env?.clock ?? systemClock;
    return {
      runId: `ledger-${clock.now()}`,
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
    const chapterIds = [
      req.chapterId,
      ...(req.extraChapterIds ?? []).filter((id) => id !== req.chapterId),
    ];
    const primaryIdx = 0;

    let totalExtracted = 0;
    let totalLocated = 0;
    let totalUnlocated = 0;
    let primaryPosition = req.position ?? 1;
    let primarySummary: string | undefined;
    const allBuilt: Array<{ op: BibleOp; meta: ProposeOpMeta }> = [];
    const seenRollupIds = new Set<string>();

    for (let idx = 0; idx < chapterIds.length; idx++) {
      const targetChapterId = chapterIds[idx];
      const suffix = idx === primaryIdx ? "" : `-${targetChapterId}`;
      const prepared = await runner.local(`prepare${suffix}`, async () => {
        const chapterPath = resolveResourcePath(
          ctx.target.path,
          "chapters",
          `${targetChapterId}.md`,
        );
        const raw = await readTextIfExists(chapterPath);
        if (!raw) {
          throw new AppError("input.not_found", `未找到章节文件：${targetChapterId}`, {
            chapterId: targetChapterId,
          });
        }
        const doc = parseChapterMarkdown(raw);
        const bible = await bibleStore.read(ctx.target.path);
        const existing = bible.chapters.find((c) => c.chapter === targetChapterId);
        const listed = existing
          ? undefined
          : (await listChapters(ctx.target.path)).find((c) => c.id === targetChapterId);
        const parsedFromId = chapterPositionFromId(targetChapterId);
        const position =
          (idx === primaryIdx ? req.position : undefined) ??
          existing?.position ??
          (listed && listed.position > 0 ? listed.position : undefined) ??
          (parsedFromId > 0 ? parsedFromId : bible.chapters.length + idx + 1);
        return {
          body: doc.body,
          title: doc.meta.title || targetChapterId,
          revision: doc.meta.revision,
          position,
          bible,
          directoryText: formatBibleDirectory(bible, doc.body),
        };
      });
      if (idx === primaryIdx) primaryPosition = prepared.position;

      ctx.state.chapterId = targetChapterId;
      ctx.state.position = prepared.position;
      ctx.state.chapterBody = prepared.body;

      const prefixBlocks: ContextBlock[] = prepared.directoryText
        ? [
            {
              id: "ledger-directory",
              layer: 2,
              text: prepared.directoryText,
              required: false,
              tokens: estimateTokensRaw(prepared.directoryText),
              reason: "已有实体与未结伏笔目录（精准复用ID）",
              source: { kind: "bible", ref: "directory" },
            },
          ]
        : [];
      const chapterText = `# ${prepared.title}\n\n${prepared.body}`;
      const chapterBlock: ContextBlock = {
        id: "ledger-chapter",
        layer: 0,
        text: chapterText,
        required: true,
        tokens: estimateTokensRaw(chapterText),
        reason: "记账目标章节正文",
        source: { kind: "chapter", ref: targetChapterId },
      };
      const packet: ContextPacket = {
        prefix: prefixBlocks,
        suffix: [chapterBlock],
        omitted: [],
        estimate: prefixBlocks.reduce((sum, b) => sum + b.tokens, chapterBlock.tokens),
      };

      const extracted = await runner.stage(
        idx === primaryIdx
          ? ledgerExtractStage
          : createLedgerExtractStage(`extract-${targetChapterId}`),
        packet,
      );
      totalExtracted += extracted.deltas.length;
      if (idx === primaryIdx && extracted.chapterSummary?.trim()) {
        primarySummary = extracted.chapterSummary.trim();
      }

      const located = await runner.local(`locate${suffix}`, async () => {
        const normBody = normalizeQuoteWhitespace(prepared.body);
        const items = extracted.deltas.map((delta) => ({
          delta,
          isLocated: Boolean(
            delta.quote &&
            (prepared.body.includes(delta.quote) || hasNormalizedQuote(normBody, delta.quote)),
          ),
        }));
        const locatedCount = items.filter((item) => item.isLocated).length;
        return { items, locatedCount, unlocatedCount: items.length - locatedCount };
      });
      totalLocated += located.locatedCount;
      totalUnlocated += located.unlocatedCount;

      const built = await runner.local(`build-proposal${suffix}`, async () => {
        const nowIso = clock.iso();
        const items = located.items.map(({ delta, isLocated }) =>
          deltaToBibleOp(delta, prepared.position, ctx.runId, nowIso, isLocated, prepared.bible),
        );
        let currentRecord: ChapterRecord | undefined;
        const summaryText = extracted.chapterSummary?.trim();
        if (summaryText) {
          const handoff = extracted.handoff;
          currentRecord = {
            chapter: targetChapterId,
            position: prepared.position,
            revision: prepared.revision,
            summary: summaryText,
            handoff: {
              ending: handoff?.ending ?? summaryText,
              openQuestions: handoff?.openQuestions ?? [],
              positions: handoff?.positions ?? {},
              carried: handoff?.carried ?? [],
            },
            hook: handoff?.hook ?? "",
            emotion: handoff?.emotion ?? "",
          };
          items.push({
            op: { type: "chapter.record", record: currentRecord },
            meta: { located: true, settlement: "settle_long_term" },
          });
        }
        const rollupItems = await buildMilestoneRollupOps({
          workPath: ctx.target.path,
          position: prepared.position,
          bible: prepared.bible,
          currentRecord,
          provenance: { source: "ledger", run: ctx.runId, chapter: prepared.position, at: nowIso },
        });
        for (const r of rollupItems) {
          if (r.op.type === "rollup.upsert" && !seenRollupIds.has(r.op.rollup.id)) {
            seenRollupIds.add(r.op.rollup.id);
            items.push(r);
          }
        }
        return items;
      });
      allBuilt.push(...built);
    }

    const proposal: PlannedBibleProposal = {
      ops: allBuilt.map((b) => b.op),
      metaList: allBuilt.map((b) => b.meta),
      from: { source: "ledger", run: ctx.runId, chapter: primaryPosition, at: clock.iso() },
    };

    return {
      chapterId: req.chapterId,
      position: primaryPosition,
      extractedCount: totalExtracted,
      locatedCount: totalLocated,
      unlocatedCount: totalUnlocated,
      droppedCount: 0,
      opsCount: proposal.ops.length,
      pending: [],
      proposal,
      ...(primarySummary ? { chapterSummary: primarySummary } : {}),
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleDir = path.join(ctx.target.path, "bible");
    const pendingFile = path.join(bibleDir, "pending.json");
    const marker = path.join(bibleDir, `${ctx.runId}.marker.json`);
    const summaryPayload = JSON.stringify(res, null, 2);

    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(summaryPayload),
        summary: "已幂等交付记账结果",
      };
    }

    if (res.proposal && res.proposal.ops.length > 0) {
      const bibleStore = createBibleStore(lock, clock);
      res.pending = await bibleStore.propose(
        ctx.target.path,
        res.proposal.ops,
        res.proposal.from,
        res.proposal.metaList,
      );
      res.opsCount = res.pending.length;
    }

    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, summaryPayload));
    return {
      runId: ctx.runId,
      deliveredPaths: [pendingFile],
      contentHash: sha256(summaryPayload),
      summary: `记账完成（抽取 ${res.extractedCount} 条，定位 ${res.locatedCount} 条，未定位保留 ${res.unlocatedCount} 条，新增待确认增量 ${res.opsCount} 条）`,
    };
  },
  async recover(record, ctx) {
    const marker = path.join(ctx.target.path, "bible", `${record.id}.marker.json`);
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
};
