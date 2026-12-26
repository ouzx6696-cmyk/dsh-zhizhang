import type { AgentTaskRoute, CognitivePhasePolicy, ModeAgentSpec } from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import {
  loadSkill,
  readSkillReference,
  resolveSkillSlot,
  type LoadedSkill,
  type SkillRoots,
} from "@zhizhang/core/skills";
import { canonicalReference, isReferenceBlockedInPhase, isSkillBlockedInPhase } from "./phase.js";

type Spec = Pick<ModeAgentSpec, "mode" | "resolveTask" | "phases">;

/** Give a user-defined command precedence over the mode's built-in task alias. */
export async function resolveTaskSlot(spec: Spec, command: string, roots: SkillRoots) {
  const direct = await resolveSkillSlot(spec.mode, command, roots);
  const task = spec.resolveTask?.(command);
  if (!task || (direct && direct.source !== "builtin"))
    return { slot: direct, command, task: undefined };
  const slot = direct ?? (await resolveSkillSlot(spec.mode, task.skillId, roots));
  return {
    slot,
    command: direct ? command : task.skillId,
    task: slot?.source === "builtin" ? task : undefined,
  };
}

export function taskAllowsReference(
  task: AgentTaskRoute | undefined,
  ref: string,
  phase?: CognitivePhasePolicy,
) {
  const key = canonicalReference(ref);
  return (
    !isReferenceBlockedInPhase(phase, ref) &&
    (!task ||
      task.requiredDocs.includes(key) ||
      task.conditionalDocs.includes(key) ||
      phase?.exclusiveReferences?.includes(key))
  );
}

export async function loadTaskSkill(
  spec: Spec,
  resolved: Awaited<ReturnType<typeof resolveTaskSlot>>,
  roots: SkillRoots,
  phase?: CognitivePhasePolicy,
  options?: { stylePack?: string; sections?: readonly string[] },
): Promise<LoadedSkill> {
  const { task, command } = resolved;
  const skill = await loadSkill(spec.mode, command, roots, options);
  if (isSkillBlockedInPhase(phase, skill.id, skill.command, skill.phase, spec.phases))
    throw new AppError("gate.denied", "技能与当前阶段不符");
  if (!task || skill.source !== "builtin") return skill;
  const docs = await Promise.all(
    task.requiredDocs.map(async (ref) => {
      if (!taskAllowsReference(task, ref, phase))
        throw new AppError("gate.denied", "任务资料与当前阶段不符");
      return (await readSkillReference(spec.mode, command, ref, roots)).text;
    }),
  );
  return {
    ...skill,
    references: skill.references.filter((ref) => taskAllowsReference(task, ref, phase)),
    body: [`【任务 ${task.id}】${task.deliverable}。${task.stop}`, skill.body, ...docs].join(
      "\n\n",
    ),
  };
}
