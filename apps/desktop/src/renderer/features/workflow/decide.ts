/** 等你决定：采纳 / 放弃候选稿。流水线面板与中栏对照视图共用这一条路径。 */
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import type { RunSummary, Target } from "../../../shared/views";
import { desktop } from "../../state/desktop";
import type { CompareSides } from "./DraftCompare";
import { hasCandidate } from "./workflow-model";

export async function decideRun(
  target: Target,
  run: Pick<RunSummary, "id" | "kind">,
  chapter: string,
  decision: "apply" | "discard",
  sides: CompareSides | null,
  candidateId?: string,
): Promise<RunSummary> {
  const chosenCandidateId = candidateId || run.id;
  // 章节候选稿：先经写作区命令落盘（采纳写正文 / 放弃记拒收），再结束这次运行。
  if (hasCandidate(run.kind) && chapter && sides) {
    if (decision === "apply") {
      const res = await desktop.workbench("fanqie.candidate.accept", {
        work: target.path,
        chapter,
        candidateId: chosenCandidateId,
        base: sides.official.revision,
      });
      if (res.staleDownstreamCandidates && res.staleDownstreamCandidates.length > 0) {
        notify({
          tone: "warning",
          text: DESKTOP_COPY.workflow.staleDownstream(res.staleDownstreamCandidates.length),
        });
      }
    } else {
      await desktop.workbench("fanqie.candidate.reject", {
        work: target.path,
        chapter,
        candidateId: chosenCandidateId,
      });
    }
  }
  return desktop.decideRun({ runId: run.id, target }, decision);
}
