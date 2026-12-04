import { commands as fanqie, previewChapterContext } from "@zhizhang/fanqie";
import { safeId, type CommandHandler } from "./commands-shared.js";

type FanqiePlanCommands =
  | "fanqie.chapter.createFromOutline"
  | "fanqie.plan.get"
  | "fanqie.plan.save"
  | "fanqie.plan.promote"
  | "fanqie.context.preview"
  | "fanqie.bible.updateEntityLocks"
  | "fanqie.bible.upsertRollup";

export const FANQIE_PLAN_HANDLERS: { [K in FanqiePlanCommands]: CommandHandler<K> } = {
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
        ...(input.volumes ? { volumes: input.volumes } : {}),
        ...(input.outlines ? { outlines: input.outlines } : {}),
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
};
