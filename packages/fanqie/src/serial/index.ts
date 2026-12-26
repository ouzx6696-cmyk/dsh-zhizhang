import { readTextIfExists, resolveResourcePathAsync } from "@zhizhang/core/fs";
import { defaultLockService } from "@zhizhang/core/lock";
import { listChapters } from "../commands/chapter.js";
import { chapterPlanRevision, planRevision } from "../commands/plan-version.js";
import {
  conflict,
  digest,
  readSerial,
  saveRun,
  settings,
  type SerialInput,
  type SerialRun,
} from "./state.js";
import {
  chapterName,
  inspectCandidate,
  origin,
  readSerialContext,
  stamp,
  verifyBranch,
  type SerialSource,
} from "./verify.js";
export {
  readSerial,
  listSerial,
  type SerialRun,
  type SerialInput,
  type SerialBranch,
  type SerialStep,
} from "./state.js";
export {
  readSerialContext,
  assertSerialCandidate,
  serialImpact,
  type SerialContext,
  type SerialSource,
} from "./verify.js";
export {
  prepareSettlement,
  confirmSettlement,
  listSerialArchives,
  readVolumeHistory,
  type SerialArchive,
  type SettlementInput,
} from "./settlement.js";

export interface SerialRequest {
  runId: string;
  branchId: string;
  chapterId: string;
  position: number;
  version: number;
  requestId: string;
  previous?: SerialSource;
  signal?: AbortSignal;
}
export interface SerialResult {
  candidateId: string;
  revision?: string;
  diagnostics?: string[];
  hardErrors?: string[];
}
export type SerialGenerator = (request: SerialRequest) => Promise<SerialResult>;
export async function previewSerial(work: string, input: SerialInput) {
  const config = settings(input);
  const { runId, startChapter, endChapter, versions } = config;
  const existing = await readSerial(work, runId);
  if (existing && digest(settings(existing)) !== digest(config))
    conflict("同一连写编号不能更改范围或版本数");
  const { baseline, blockers } = await origin(work, startChapter);
  if (existing && existing.baseline !== baseline)
    blockers.push("原连写依据发生变化，请核对影响后另开分支");
  const branches = Array.from({ length: versions }, (_, i) => `${runId}-v${i + 1}`);
  const chapterIds = Array.from({ length: endChapter - startChapter + 1 }, (_, i) =>
    chapterName(startChapter + i),
  );
  const revision = digest([config, baseline, await planRevision(work), existing?.revision]);
  return { revision, baseline, blockers, branches, chapterIds, existing };
}

/** Only the serial lease spans generation. Candidate writes use the normal work lock. */
export async function runSerial(
  work: string,
  input: SerialInput,
  generate: SerialGenerator,
  signal?: AbortSignal,
): Promise<SerialRun> {
  return defaultLockService.write({ kind: "serial", path: work }, async () => {
    const preview = await previewSerial(work, input);
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== preview.revision &&
      input.expectedRevision !== preview.existing?.revision
    )
      conflict("连写预览或断点已更新，请刷新");
    const run: SerialRun = preview.existing ?? {
      ...settings(input),
      baseline: preview.baseline,
      status: "running",
      reason: undefined,
      updatedAt: "new",
      revision: "new",
      pending: undefined,
      branches: preview.branches.map((branchId, i) => ({ branchId, version: i + 1, steps: [] })),
    };
    const stop = (status: SerialRun["status"], reason?: string) => {
      run.status = status;
      run.reason = reason;
      return saveRun(work, run);
    };
    if (preview.blockers.length) return stop("blocked", preview.blockers.join("；"));
    try {
      for (const branch of run.branches) await verifyBranch(work, run, branch);
      if (run.status === "completed") return run;
      for (const branch of run.branches) {
        const { branchId, version } = branch;
        while (run.startChapter + branch.steps.length <= run.endChapter) {
          if (signal?.aborted) return stop("cancelled", "已取消，断点保留");
          const position = run.startChapter + branch.steps.length;
          const chapterId = chapterName(position);
          const rows = (await listChapters(work, { readonly: true })).filter(
            (r) => r.position === position,
          );
          if (
            rows.length &&
            (rows.length !== 1 || rows[0].id !== chapterId || rows[0].status !== "planned")
          )
            return stop("blocked", `${chapterId} 已有正文或同号章`);
          const plan = await chapterPlanRevision(work, position);
          const requestId = `serial-${digest([run.baseline, branchId, position]).slice(0, 32)}`;
          if (
            run.pending &&
            (run.pending.requestId !== requestId || run.pending.planRevision !== plan)
          )
            return stop("blocked", "断点或当章规划已变化");
          run.pending = { branchId, chapterId, requestId, planRevision: plan };
          await stop("running");
          const { previous, blockers } = await readSerialContext(work, position, branchId);
          if (blockers.length) return stop("blocked", blockers.join("；"));
          // draft_stage commits markdown and metadata together. A crash before our checkpoint
          // must reuse that exact candidate, never launch the model again for the same request.
          const exists = await readTextIfExists(
            await resolveResourcePathAsync(work, "candidates", chapterId, `${requestId}.md`),
          );
          const result: SerialResult =
            exists === undefined
              ? await generate({
                  runId: run.runId,
                  branchId,
                  version,
                  position,
                  chapterId,
                  requestId,
                  previous,
                  signal,
                })
              : { candidateId: requestId };
          if (result.candidateId !== requestId) conflict("候选编号与分支请求不符");
          const { candidate, parsed, fingerprint } = await inspectCandidate(
            work,
            branchId,
            chapterId,
            requestId,
            previous,
          );
          if (
            (result.revision && candidate.revision !== result.revision) ||
            (parsed.planRevision && parsed.planRevision !== plan) ||
            (await chapterPlanRevision(work, position)) !== plan
          )
            conflict("生成期间候选或规划发生变化");
          const hardErrors = [
            ...new Set([
              ...(result.hardErrors ?? []),
              ...(parsed.gate?.hits ?? []),
              ...(parsed.gate?.reasons ?? []),
            ]),
          ];
          const diagnostics = [
            ...new Set([
              ...(result.diagnostics ?? []),
              ...(parsed.gate?.reasons ?? []),
              ...(parsed.gate?.hints ?? []),
            ]),
          ];
          branch.steps.push({
            chapterId,
            position,
            requestId,
            candidateId: requestId,
            revision: candidate.revision,
            fingerprint,
            planRevision: plan,
            source: stamp(previous),
            diagnostics,
            hardErrors,
          });
          run.pending = undefined;
          await stop("running");
          if (hardErrors.length) return stop("blocked", hardErrors.join("；"));
          if (signal?.aborted) return stop("cancelled", "已取消，已保存候选");
          await verifyBranch(work, run, branch);
        }
      }
      return stop("completed");
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return stop(signal?.aborted ? "cancelled" : "blocked", reason);
    }
  });
}
