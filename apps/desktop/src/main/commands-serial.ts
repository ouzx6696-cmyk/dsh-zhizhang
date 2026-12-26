import { runAssistantRound } from "@zhizhang/agent";
import { AppError } from "@zhizhang/core/errors";
import { renderContextPacket } from "@zhizhang/core/agent";
import { commands as fanqie, assembleChapterContext, serial } from "@zhizhang/fanqie";
import type { CommandGroup, CommandHandler, CommandCtx } from "./commands-shared.js";

const controllers = new Map<string, AbortController>();
const keyOf = (work: string, runId: string) => `${work}\u0000${runId}`;

function cleanBody(text: string) {
  return text
    .trim()
    .replace(/^```(?:markdown|md)?\s*\n?/i, "")
    .replace(/\n?```$/i, "")
    .trim();
}

async function generateCandidate(
  ctx: CommandCtx,
  work: string,
  runId: string,
  request: serial.SerialRequest,
) {
  if (!ctx.models) throw new AppError("model.auth", "请先配置主模型");
  const binding = ctx.models.bindingForTier("primary");
  const sessionId = `serial-${runId}-${request.requestId}`;
  const prepared = await assembleChapterContext(
    work,
    { chapterId: request.chapterId, branchId: request.branchId, purpose: "draft" },
    { sessionId, lock: ctx.locks },
  );
  if (!prepared.diagnostics.canStage || !prepared.contextProof) {
    throw new AppError(
      "gate.denied",
      prepared.diagnostics.blockers?.join("；") || "本章上下文尚未就绪",
    );
  }
  const rendered = renderContextPacket(prepared.packet);
  const timeout = AbortSignal.timeout(240_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const answer = await runAssistantRound({
    port: ctx.models.port(),
    limiter: ctx.models.limiter(),
    clock: ctx.clock,
    scope: "serial",
    signal,
    contextWindow: binding.contextWindow,
    request: {
      connection: binding.connection,
      model: binding.model,
      system: `${rendered.system}\n\n【交付要求】只输出本章正文，不写分析、工程说明或附录；严格服从当章轻纲与揭示上限。`,
      messages: [
        {
          role: "user",
          id: request.requestId,
          at: ctx.clock.now(),
          text: rendered.user || `请续写 ${request.chapterId}`,
        },
      ],
      tools: [],
      maxOutput: Math.min(12_000, binding.maxTokens),
      cacheRetention: "none",
    },
  });
  const body = cleanBody(answer.text);
  if (!body) throw new AppError("model.output_invalid", "模型未返回本章正文");
  const title =
    prepared.resolvedPlan.outlineItem?.title || prepared.existingTitle || `第${request.position}章`;
  const staged = await fanqie.stageCandidateDraft(
    work,
    {
      chapterId: request.chapterId,
      title,
      body,
      candidateId: request.requestId,
      derivedFrom: prepared.derivedFrom,
      expectedPlanRevision: prepared.planRevision,
      expectedTargetHash: prepared.targetHash,
      sourceConversationId: sessionId,
      contextProof: prepared.contextProof,
    },
    ctx.locks,
    ctx.clock,
  );
  return {
    candidateId: staged.candidateId,
    diagnostics: staged.gate.reasons,
    hardErrors: staged.gate.passed ? [] : staged.gate.reasons,
  };
}

export const SERIAL_HANDLERS: { [K in CommandGroup<"fanqie.serial">]: CommandHandler<K> } = {
  async "fanqie.serial.list"(input, ctx) {
    return serial.listSerial(ctx.inside(input.work));
  },
  async "fanqie.serial.preview"(input, ctx) {
    const { work, ...rest } = input;
    return serial.previewSerial(ctx.inside(work), rest);
  },
  async "fanqie.serial.run"(input, ctx) {
    const work = ctx.inside(input.work);
    const key = keyOf(work, input.runId);
    if (controllers.has(key)) throw new AppError("storage.conflict", "同一连写任务正在运行");
    const controller = new AbortController();
    controllers.set(key, controller);
    try {
      const { work: _work, ...rest } = input;
      return await serial.runSerial(
        work,
        { ...rest, mode: "trial" },
        (request) => generateCandidate(ctx, work, input.runId, request),
        controller.signal,
      );
    } finally {
      if (controllers.get(key) === controller) controllers.delete(key);
    }
  },
  async "fanqie.serial.cancel"(input, ctx) {
    const work = ctx.inside(input.work);
    const controller = controllers.get(keyOf(work, input.runId));
    if (!controller) return { cancelled: false };
    controller.abort();
    return { cancelled: true };
  },
  async "fanqie.serial.impact"(input, ctx) {
    return serial.serialImpact(ctx.inside(input.work), input.runId);
  },
  async "fanqie.serial.settlementPreview"(input, ctx) {
    const { work, ...rest } = input;
    return serial.prepareSettlement(ctx.inside(work), rest);
  },
  async "fanqie.serial.settlementConfirm"(input, ctx) {
    const { work, ...rest } = input;
    return serial.confirmSettlement(ctx.inside(work), rest);
  },
  async "fanqie.serial.archives"(input, ctx) {
    return serial.listSerialArchives(ctx.inside(input.work));
  },
  async "fanqie.serial.history"(input, ctx) {
    return serial.readVolumeHistory(ctx.inside(input.work), input.revision);
  },
  async "fanqie.serial.archivePreview"(input, ctx) {
    const { work, ...rest } = input;
    return serial.prepareSettlement(ctx.inside(work), rest);
  },
};
