import { legacySnapshot, previewLocalSource, previewUpload } from "./services/import-snapshot.js";
import { SERIAL_HANDLERS } from "./commands-serial.js";
import { EXCHANGE_HANDLERS } from "./commands-exchange.js";
import { AppError } from "@zhizhang/core/errors";
import { runAssistantRound } from "@zhizhang/agent";
import { openingGuide } from "@zhizhang/fanqie/studio";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWrite, normalizePathKey, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import { commands as fanqie, previewChapterContext, FANQIE_TASKS } from "@zhizhang/fanqie";
import { computeSerialBuffer } from "@zhizhang/fanqie/view";
import { safeId, workDirName, type CommandGroup, type CommandHandler } from "./commands-shared.js";

import { AsyncResource } from "node:async_hooks";
// 后台学习必须独立排队，不继承保存命令的可重入锁。
const learningScope = new AsyncResource("edit-learning");
const learningTailByWork = new Map<string, Promise<void>>();

function scheduleEditLearning(work: string, task: () => Promise<void>): void {
  const key = normalizePathKey(work);
  const prev = learningTailByWork.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      const exists = await fs.access(work).then(
        () => true,
        () => false,
      );
      if (!exists) return;
      await task();
    })
    .finally(() => {
      if (learningTailByWork.get(key) === next) learningTailByWork.delete(key);
    });
  learningTailByWork.set(key, next);
}

/** 等待所有排队中的编辑风格后台学习任务落盘完成（用于优雅退出）。 */
export async function flushPendingLearning(): Promise<void> {
  await Promise.allSettled([...learningTailByWork.values()]);
}

async function snapshotRevision(
  work: string,
  rows: unknown,
  bufferConfig: { publishedThrough?: string; dailyTargetChars?: number },
): Promise<string> {
  const structure = (await readTextIfExists(path.join(work, "plan", "structure.json"))) ?? "[]";
  return sha256(JSON.stringify({ rows, structure, bufferConfig }));
}

export const FANQIE_HANDLERS: { [K in CommandGroup<"fanqie">]: CommandHandler<K> } = {
  ...SERIAL_HANDLERS,
  ...EXCHANGE_HANDLERS,
  async "fanqie.work.metadata"(input, ctx) {
    return fanqie.getWork(ctx.inside(input.work));
  },
  async "fanqie.work.protection"({ work, confirmed, ...patch }, ctx) {
    if (!confirmed) throw new AppError("gate.denied", "请单独确认已发和定时保护范围");
    return fanqie.updatePublicationProtection(
      ctx.inside(work),
      { ...patch, confirmed: true },
      ctx.locks,
    );
  },
  async "fanqie.chapter.previewMerge"({ work, ...input }, ctx) {
    return fanqie.previewMergeChapters(ctx.inside(work), input, ctx.locks);
  },
  async "fanqie.chapter.createFromOutline"(input, ctx) {
    const work = ctx.inside(input.work);
    const doc = await fanqie.createChapterFromOutline(
      work,
      {
        position: input.position,
        ...(input.chapterId ? { chapterId: safeId(input.chapterId, "chapterId") } : {}),
      },
      ctx.locks,
    );
    const row = fanqie.chapterDocToRow(doc, doc.meta.id);
    return {
      id: doc.meta.id,
      title: doc.meta.title,
      revision: doc.meta.revision,
      row,
    };
  },
  async "fanqie.plan.get"(input, ctx) {
    return fanqie.readWorkPlan(ctx.inside(input.work));
  },
  async "fanqie.plan.save"(input, ctx) {
    return fanqie.saveWorkPlan(
      ctx.inside(input.work),
      {
        baseRevision: input.baseRevision,
        ...(input.volumes ? { volumes: input.volumes, baseVolumes: input.baseVolumes } : {}),
        ...(input.outlines ? { outlines: input.outlines, baseOutlines: input.baseOutlines } : {}),
      },
      ctx.locks,
      ctx.clock,
    );
  },
  async "fanqie.plan.promote"(input, ctx) {
    return fanqie.promotePlanProposal(
      ctx.inside(input.work),
      safeId(input.proposalId, "proposalId"),
      ctx.locks,
      ctx.clock,
      { revision: input.revision, baseRevision: input.baseRevision },
    );
  },
  async "fanqie.context.preview"(input, ctx) {
    const work = ctx.inside(input.work);
    const brief = input.brief
      ? {
          ...(input.brief.goal ? { goal: input.brief.goal } : {}),
          ...(input.brief.agreedBeats ? { agreedBeats: input.brief.agreedBeats } : {}),
          ...(input.brief.mustKeepQuotes ? { mustKeepQuotes: input.brief.mustKeepQuotes } : {}),
          ...(input.brief.avoidPatterns ? { avoidPatterns: input.brief.avoidPatterns } : {}),
          ...(input.brief.boundCardIds ? { boundCardIds: input.brief.boundCardIds } : {}),
        }
      : undefined;
    const posNum =
      input.position !== undefined && Number.isFinite(Number(input.position))
        ? Number(input.position)
        : undefined;
    return previewChapterContext(
      work,
      {
        chapterId: safeId(input.chapterId, "chapterId"),
        ...(posNum !== undefined ? { position: posNum } : {}),
        ...(input.note ? { note: input.note } : {}),
        ...(input.grade ? { grade: input.grade } : {}),
        ...(input.targetWords !== undefined ? { targetWords: input.targetWords } : {}),
        ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
        ...(input.maxActHan !== undefined ? { maxActHan: input.maxActHan } : {}),
        ...(input.noProse ? { noProse: true } : {}),
        ...(input.continueFromExisting ? { continueFromExisting: true } : {}),
        ...(input.previousCandidateId
          ? { previousCandidateId: safeId(input.previousCandidateId, "previousCandidateId") }
          : {}),
        ...(brief ? { brief } : {}),
      },
      {
        libraryRoot: ctx.roots().library,
        lock: ctx.locks,
      },
    );
  },
  async "fanqie.bible.updateEntityLocks"(input, ctx) {
    return fanqie.updateEntityLockedRules(
      ctx.inside(input.work),
      input.entityId,
      input.locked,
      ctx.locks,
    );
  },
  async "fanqie.bible.upsertRollup"(input, ctx) {
    return fanqie.upsertMemoryRollup(ctx.inside(input.work), input.rollup, ctx.locks);
  },
  async "fanqie.snapshot"(input, ctx) {
    const work = ctx.inside(input.work);
    const meta = await fanqie.getWork(work);
    const rows = await fanqie.listChapters(work, ctx.readonly?.() ? { readonly: true } : undefined);
    const bufferConfig = {
      writing: meta.writing,
      scheduledLocks: meta.scheduledLocks,
      publishedThrough: meta.publishedThrough,
      dailyTargetChars: meta.dailyTargetChars,
    };
    const revision = await snapshotRevision(work, rows, bufferConfig);
    if (input.since === revision) return { revision, full: false, rows: [], removedIds: [] };
    const buffer = computeSerialBuffer(rows, bufferConfig);
    return {
      revision,
      full: true,
      rows,
      removedIds: [],
      buffer,
      writing: meta.writing,
      scheduledLocks: meta.scheduledLocks,
    };
  },
  async "fanqie.chapter.get"(input, ctx) {
    const doc = await fanqie.readChapter(ctx.inside(input.work), input.chapter);
    return {
      id: doc.meta.id,
      title: doc.meta.title,
      body: doc.body,
      revision: doc.meta.revision,
      status: doc.meta.status,
    };
  },
  async "fanqie.chapter.history"(input, ctx) {
    const work = ctx.inside(input.work);
    const chapter = safeId(input.chapter, "chapter");
    const snapshots = await fanqie.listChapterHistory(work, chapter);
    if (!input.snapshot) return { snapshots };
    const snap = await fanqie.readChapterHistorySnapshot(work, chapter, input.snapshot);
    return {
      snapshots,
      fileName: snap.fileName,
      title: snap.title,
      body: snap.body,
      revision: snap.revision,
      savedAt: snap.savedAt,
    };
  },
  async "fanqie.chapter.save"(input, ctx) {
    const work = ctx.inside(input.work);
    const chapter = safeId(input.chapter, "chapter");
    const before = await fanqie.readChapter(work, chapter).catch(() => undefined);
    const doc = await fanqie.saveChapter(
      work,
      {
        chapterId: chapter,
        body: input.body,
        ...(input.title ? { title: input.title } : {}),
        expectedRevision: input.base,
        ...(input.createOnly ? { createOnly: true } : {}),
        ...(input.allowEmpty ? { allowEmpty: true } : {}),
      },
      ctx.locks,
    );
    if (before && before.body.trim().length > 0 && before.body !== doc.body) {
      const clockIso = ctx.clock.iso();
      const locks = ctx.locks;
      const beforeBody = before.body;
      const afterBody = doc.body;
      const lease = ctx.captureWriteLease?.();
      const learn = () =>
        fanqie
          .recordChapterEditLearning(
            work,
            {
              chapterId: chapter,
              beforeBody,
              afterBody,
              nowIso: clockIso,
              proposeOnly: true,
            },
            locks,
          )
          .then(() => undefined);
      learningScope.runInAsyncScope(() =>
        scheduleEditLearning(work, () =>
          (lease ? lease(learn) : learn()).catch((err: unknown) => {
            ctx.log?.("learning_record_failed", {
              chapter,
              message: err instanceof Error ? err.message : String(err),
            });
          }),
        ),
      );
    }
    const row = fanqie.chapterDocToRow(doc, chapter);
    return { revision: doc.meta.revision, row };
  },
  async "fanqie.chapter.reopen"(input, ctx) {
    return fanqie.reopenChapter(
      ctx.inside(input.work),
      safeId(input.chapter, "chapter"),
      input.base,
      ctx.locks,
      ctx.clock,
    );
  },
  async "fanqie.chapter.review"(input, ctx) {
    const doc = await fanqie.reviewChapter(
      ctx.inside(input.work),
      {
        chapterId: safeId(input.chapter, "chapter"),
        verdict: input.verdict,
        ...(input.quotes ? { quotes: input.quotes } : {}),
        expectedRevision: input.base,
      },
      ctx.locks,
    );
    return {
      status: "reviewed" as const,
      verdict: input.verdict,
      revision: doc.meta.revision,
    };
  },
  async "fanqie.chapter.finalize"(input, ctx) {
    const doc = await fanqie.finalizeChapter(
      ctx.inside(input.work),
      {
        chapterId: input.chapter,
        expectedRevision: input.base,
      },
      ctx.locks,
    );
    return { status: "final", revision: doc.meta.revision };
  },
  async "fanqie.chapter.merge"(input, ctx) {
    return fanqie.mergeChapters(
      ctx.inside(input.work),
      {
        chapterIds: input.chapterIds.map((id) => safeId(id, "chapterIds")),
        expectedRevisions: input.expectedRevisions,
        ...(input.title ? { title: input.title } : {}),
        ...(input.renumberSubsequent !== undefined
          ? { renumberSubsequent: input.renumberSubsequent }
          : {}),
      },
      ctx.locks,
      ctx.clock,
    );
  },
  async "fanqie.candidate.list"(input, ctx) {
    return {
      candidates: await fanqie.listCandidates(
        ctx.inside(input.work),
        input.chapter,
        input.pendingOnly,
      ),
    };
  },
  async "fanqie.candidate.get"(input, ctx) {
    return fanqie.readCandidate(ctx.inside(input.work), input.chapter, input.candidateId);
  },
  async "fanqie.candidate.accept"(input, ctx) {
    const work = ctx.inside(input.work);
    const doc = await fanqie.acceptCandidate(
      work,
      {
        chapterId: input.chapter,
        candidateId: input.candidateId,
        expectedRevision: input.base,
        expectedCandidateRevision: input.candidateRevision,
        ...(input.mergedBody !== undefined ? { mergedBody: input.mergedBody } : {}),
      },
      ctx.locks,
    );
    return {
      revision: doc.meta.revision,
      staleDownstreamCandidates: doc.staleDownstreamCandidates,
    };
  },
  async "fanqie.candidate.reject"(input, ctx) {
    return fanqie.rejectCandidate(
      ctx.inside(input.work),
      {
        chapterId: input.chapter,
        candidateId: input.candidateId,
        expectedCandidateRevision: input.candidateRevision,
        ...(input.reason ? { reason: input.reason } : {}),
      },
      ctx.locks,
    );
  },
  async "fanqie.trial"(input, ctx) {
    if (!ctx.models) throw new AppError("model.auth", "请先配置主模型");
    const binding = ctx.models.bindingForTier("primary");
    const { guide } = openingGuide({
      position: 1,
      pace: input.pace,
      genre: input.pace === "steady" ? "现实" : "",
      trial: true,
    });
    const route = FANQIE_TASKS[input.task ?? "opening"];
    const instruction =
      input.task === "write"
        ? "贴紧来稿视角、未完动作和说话距离，接写后续。只给新正文，不重述来稿。"
        : input.task === "review"
          ? "只诊断最影响追读的一处问题，逐字引用原句、说明影响，再指出必须保留的好戏。"
          : input.task === "scene"
            ? "找出人物真正的阻力与选择，给一个转折动作和收笔位置。"
            : input.task === "idea"
              ? "根据作者指定范围给出读者期待、对手动机、选择与可见结果，或书名简介。"
              : guide;
    const answer = await runAssistantRound({
      port: ctx.models.port(),
      limiter: ctx.models.limiter(),
      clock: ctx.clock,
      scope: "trial",
      signal: AbortSignal.timeout(90000),
      contextWindow: binding.contextWindow,
      request: {
        connection: binding.connection,
        model: binding.model,
        system: [route.deliverable, instruction, route.stop].join("\n"),
        messages: [{ role: "user", id: "idea", at: ctx.clock.now(), text: input.idea }],
        tools: [],
        maxOutput: Math.min(input.task ? 4096 : 700, binding.maxTokens),
        cacheRetention: "none",
      },
    });
    const body = input.task
      ? answer.text.trim()
      : answer.text
          .trim()
          .split(/\r?\n/)
          .find((line) => line.trim() && !line.startsWith("#"))
          ?.trim();
    if (!body) throw new AppError("model.output_invalid", "模型未返回试写正文");
    return { body };
  },
  async "fanqie.work.create"(input, ctx) {
    const root = ctx.inside(input.root);
    const workPath = path.join(root, workDirName(input.title));
    await fanqie.createWork(
      workPath,
      {
        writing: input.writing,
        id: `w-${ctx.clock.now().toString(36)}`,
        title: input.title,
        grade: input.grade,
        ...(input.scale ? { scale: input.scale } : {}),
      },
      ctx.locks,
    );
    if (input.premise.trim()) {
      await atomicWrite(path.join(workPath, "plan", "premise.md"), `${input.premise.trim()}\n`);
    }
    if (input.opening && input.openingPace)
      await atomicWrite(
        path.join(workPath, "plan", "opening.json"),
        JSON.stringify({ pace: input.openingPace }),
      );
    if (input.opening)
      await fanqie.saveChapter(
        workPath,
        { chapterId: "ch-001", title: "第一章", body: input.opening, createOnly: true },
        ctx.locks,
      );
    return { workPath };
  },
  async "fanqie.work.inspect"(input, ctx) {
    const work = ctx.inside(input.work);
    return fanqie.inspectWorkCommand(
      work,
      {
        ...(input.chapterIds
          ? { chapterIds: input.chapterIds.map((id) => safeId(id, "chapterIds")) }
          : {}),
        ...(input.actId ? { actId: input.actId } : {}),
        ...(input.includeSeams !== undefined ? { includeSeams: input.includeSeams } : {}),
        ...(input.includeVoiceBaseline !== undefined
          ? { includeVoiceBaseline: input.includeVoiceBaseline }
          : {}),
        ...(input.includeOverdueForeshadowing !== undefined
          ? { includeOverdueForeshadowing: input.includeOverdueForeshadowing }
          : {}),
        ...(input.codes ? { codes: input.codes } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(ctx.readonly?.() ? { readonly: true } : {}),
      },
      ctx.locks,
    );
  },
  async "fanqie.work.previewLegacy"(input, ctx) {
    const root = ctx.inside(input.root);
    if (input.upload) return previewUpload(root, input);
    const sourcePath = ctx.inside(input.sourcePath);
    return previewLocalSource(root, sourcePath, input);
  },
  async "fanqie.work.importLegacy"(input, ctx) {
    const worksRoot = ctx.inside(input.root);
    const resolvedLocal =
      input.snapshotId && !path.isAbsolute(input.sourcePath)
        ? undefined
        : input.sourcePath
          ? (() => {
              try {
                return ctx.inside(input.sourcePath);
              } catch {
                return undefined;
              }
            })()
          : undefined;
    const snapshot = input.snapshotId
      ? await legacySnapshot(worksRoot, input.snapshotId, input, resolvedLocal)
      : undefined;
    const sourcePath = snapshot?.path ?? ctx.inside(input.sourcePath);
    const result = await fanqie.importLegacyWork(
      {
        worksRoot,
        sourceBytes: snapshot?.bytes,
        workId: workDirName(input.title),
        title: input.title,
        sourcePath,
        sourceKind: input.sourceKind,
        grade: input.grade,
        ...(input.scale ? { scale: input.scale } : {}),
        ...(input.chapterStatus ? { chapterStatus: input.chapterStatus } : {}),
        ...(input.onDuplicate ? { onDuplicate: input.onDuplicate } : {}),
        ...(input.prefaceMode ? { prefaceMode: input.prefaceMode } : {}),
        ...(input.stripNotes !== undefined ? { stripNotes: input.stripNotes } : {}),
        ...(input.allowEmpty !== undefined ? { allowEmpty: input.allowEmpty } : {}),
        ...(input.publishedThrough ? { publishedThrough: input.publishedThrough } : {}),
      },
      ctx.locks,
      ctx.clock,
    );
    return {
      workPath: result.workPath,
      chapterCount: result.chapterCount,
      totalWords: result.totalWords,
      backupDir: result.backupDir,
      ...(result.extrasCount !== undefined ? { extrasCount: result.extrasCount } : {}),
      ...(result.duplicateCount !== undefined ? { duplicateCount: result.duplicateCount } : {}),
    };
  },
  async "fanqie.work.settings"(input, ctx) {
    const { work, ...patch } = input;
    if (patch.publishedThrough !== undefined)
      throw new AppError("gate.denied", "请在连载管理中单独确认已发边界");
    return fanqie.updateWorkSettings(ctx.inside(work), patch, ctx.locks);
  },
  async "fanqie.bible.get"(input, ctx) {
    return fanqie.readBible(ctx.inside(input.work), ctx.locks);
  },
  async "fanqie.bible.view"(input, ctx) {
    return fanqie.viewBibleAt(ctx.inside(input.work), input.position, ctx.locks);
  },
  async "fanqie.bible.propose"(input, ctx) {
    return {
      items: await fanqie.proposeBibleOps(ctx.inside(input.work), input.ops, input.from, ctx.locks),
    };
  },
  async "fanqie.bible.decide"(input, ctx) {
    await fanqie.decideBiblePending(
      ctx.inside(input.work),
      input.id,
      input.decision,
      ctx.locks,
      input.overrideConflict ? { overrideConflict: true } : undefined,
    );
    return { ok: true };
  },
  async "fanqie.bible.decideMany"(input, ctx) {
    return fanqie.decideManyBiblePending(
      ctx.inside(input.work),
      input.ids,
      input.decision,
      ctx.locks,
      input.overrideConflict ? { overrideConflict: true } : undefined,
    );
  },
  async "fanqie.bible.audit"(input, ctx) {
    return {
      findings: await fanqie.auditBible(ctx.inside(input.work), input.upTo, ctx.locks),
    };
  },
  async "fanqie.bible.trace"(input, ctx) {
    return fanqie.traceBibleEntity(
      ctx.inside(input.work),
      input.query,
      {
        includeBody: input.includeBody,
        maxBodyHits: input.maxBodyHits,
        ...(ctx.readonly?.() ? { readonly: true } : {}),
      },
      ctx.locks,
    );
  },
  async "fanqie.reference.bind"(input, ctx) {
    const work = ctx.inside(input.work);
    await fanqie.getWork(work);
    return fanqie.bindReferenceCards(
      work,
      ctx.roots().library,
      {
        sourceId: input.sourceId,
        cardIds: input.cardIds,
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.chapterId ? { chapterId: safeId(input.chapterId, "chapterId") } : {}),
      },
      ctx.clock.iso(),
      ctx.locks,
    );
  },
  async "fanqie.reference.list"(input, ctx) {
    const work = ctx.inside(input.work);
    await fanqie.getWork(work);
    return { bindings: await fanqie.readWorkReferenceBindings(work) };
  },
};
