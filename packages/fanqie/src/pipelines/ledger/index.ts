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
import { int, obj, opt, parseJson, str, type Infer } from "@zhizhang/core/schema";
import { hasNormalizedQuote, normalizeQuoteWhitespace } from "@zhizhang/core/text";
import { createBibleStore, type ProposeOpMeta } from "../../bible/store.js";
import type { BibleOp, PendingItem, Provenance } from "../../bible/types.js";
import { listChapters } from "../../commands/chapter.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../../domain/chapter.js";
import {
  deltaToBibleOp,
  ExtractedDeltaSchema,
  formatBibleDirectory,
  LEDGER_EXTRACT_SHAPE,
  type ExtractedDeltaResult,
} from "./extract.js";

export const LedgerReq = obj({
  chapterId: str({ min: 1 }),
  position: opt(int({ min: 1 })),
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

export const ledgerExtractStage: StageSpec<
  { chapterId: string; position: number; body: string },
  ExtractedDeltaResult
> = {
  id: "extract",
  title: "抽取账本增量与章末交接",
  role: "extractor",
  method: { stage: "fanqie.ledger.extract" },
  input: (ctx) => ({
    chapterId: String(ctx.state.chapterId ?? ""),
    position: Number(ctx.state.position ?? 1),
    body: String(ctx.state.chapterBody ?? ""),
  }),
  shape: LEDGER_EXTRACT_SHAPE,
  format: "json",
  parse: (raw) => parseJson(raw, ExtractedDeltaSchema, "ledger.extract"),
};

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

    const prepared = await runner.local("prepare", async () => {
      const chapterPath = resolveResourcePath(ctx.target.path, "chapters", `${req.chapterId}.md`);
      const raw = await readTextIfExists(chapterPath);
      if (!raw) {
        throw new AppError("input.not_found", `未找到章节文件：${req.chapterId}`, {
          chapterId: req.chapterId,
        });
      }
      const doc = parseChapterMarkdown(raw);
      const bible = await bibleStore.read(ctx.target.path);
      const existing = bible.chapters.find((c) => c.chapter === req.chapterId);
      const listed = existing
        ? undefined
        : (await listChapters(ctx.target.path)).find((c) => c.id === req.chapterId);
      const parsedFromId = chapterPositionFromId(req.chapterId);
      const position =
        req.position ??
        existing?.position ??
        (listed && listed.position > 0 ? listed.position : undefined) ??
        (parsedFromId > 0 ? parsedFromId : bible.chapters.length + 1);
      return {
        body: doc.body,
        title: doc.meta.title || req.chapterId,
        revision: doc.meta.revision,
        position,
        bible,
        directoryText: formatBibleDirectory(bible),
      };
    });

    ctx.state.chapterId = req.chapterId;
    ctx.state.position = prepared.position;
    ctx.state.chapterBody = prepared.body;

    const prefixBlocks: ContextBlock[] = [];
    if (prepared.directoryText) {
      prefixBlocks.push({
        id: "ledger-directory",
        layer: 2,
        text: prepared.directoryText,
        required: false,
        tokens: estimateTokensRaw(prepared.directoryText),
        reason: "已有实体与未结伏笔目录（精准复用ID）",
        source: { kind: "bible", ref: "directory" },
      });
    }
    const chapterText = `# ${prepared.title}\n\n${prepared.body}`;
    const chapterBlock: ContextBlock = {
      id: "ledger-chapter",
      layer: 0,
      text: chapterText,
      required: true,
      tokens: estimateTokensRaw(chapterText),
      reason: "记账目标章节正文",
      source: { kind: "chapter", ref: req.chapterId },
    };

    const packet: ContextPacket = {
      prefix: prefixBlocks,
      suffix: [chapterBlock],
      omitted: [],
      estimate: prefixBlocks.reduce((sum, b) => sum + b.tokens, chapterBlock.tokens),
    };

    const extracted = await runner.stage(ledgerExtractStage, packet);

    const located = await runner.local("locate", async () => {
      const normBody = normalizeQuoteWhitespace(prepared.body);
      const items = extracted.deltas.map((delta) => ({
        delta,
        isLocated: Boolean(
          delta.quote &&
          (prepared.body.includes(delta.quote) || hasNormalizedQuote(normBody, delta.quote)),
        ),
      }));
      const locatedCount = items.filter((item) => item.isLocated).length;
      return {
        items,
        locatedCount,
        unlocatedCount: items.length - locatedCount,
      };
    });

    const proposal = await runner.local(
      "build-proposal",
      async (): Promise<PlannedBibleProposal> => {
        const nowIso = clock.iso();
        const built = located.items.map(({ delta, isLocated }) =>
          deltaToBibleOp(delta, prepared.position, ctx.runId, nowIso, isLocated, prepared.bible),
        );
        const summaryText = extracted.chapterSummary?.trim();
        if (summaryText) {
          const handoff = extracted.handoff;
          built.push({
            op: {
              type: "chapter.record",
              record: {
                chapter: req.chapterId,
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
              },
            },
            meta: {
              located: true,
              settlement: "settle_long_term",
            },
          });
        }
        return {
          ops: built.map((b) => b.op),
          metaList: built.map((b) => b.meta),
          from: {
            source: "ledger",
            run: ctx.runId,
            chapter: prepared.position,
            at: nowIso,
          },
        };
      },
    );

    return {
      chapterId: req.chapterId,
      position: prepared.position,
      extractedCount: extracted.deltas.length,
      locatedCount: located.locatedCount,
      unlocatedCount: located.unlocatedCount,
      droppedCount: 0,
      opsCount: proposal.ops.length,
      pending: [],
      proposal,
      ...(extracted.chapterSummary?.trim()
        ? { chapterSummary: extracted.chapterSummary.trim() }
        : {}),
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
