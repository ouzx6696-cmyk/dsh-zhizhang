/**
 * 4 个通用 Lead Agent 工具（与领域原子工具正交，按字典序并入 Tier 0）：
 *  1. skill_load         — 渐进式加载 Skill（Level 2 SKILL.md + 风格覆盖层 / Level 3 references）
 *  2. subagent_run       — 委派专家子代理（支持单路与 Shared-Prefix Fan-Out 多路并行）
 *  3. canvas_focus       — 引导界面画布跳转（hostOnly，MCP 自动过滤）
 *  4. session_checkpoint — Manus 复述检查点（长任务中刷新目标与进度，防止目标漂移）
 */
import type {
  AgentTaskRoute,
  CognitivePhaseId,
  ModeAgentSpec,
  ModeTarget,
} from "@zhizhang/core/agent";
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, desc, int, lit, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import { readSkillReference, renderCompatBridge, type LoadedSkill } from "@zhizhang/core/skills";
import { AGENT_ROLES, defineTool, SUBAGENT_KINDS, type ToolDefinition } from "@zhizhang/core/tool";
import {
  canonicalReference,
  findPhasePolicy,
  isReferenceBlockedInPhase,
  isSkillBlockedInPhase,
  resolvePhaseForSkill,
  type PhaseTransitionReason,
} from "./phase.js";
import { totalUsageTokens } from "./round.js";
import { loadTaskSkill, resolveTaskSlot, taskAllowsReference } from "./task-skill.js";

export interface UniversalToolHooks {
  target?: ModeTarget;
  route?: AgentTaskRoute;
  referenceSelection?: { selected?: string };
  onSkillLoaded?(skillId: string, title: string): void;
  getActivePhase?(): CognitivePhaseId | undefined;
  onPhaseChanged?(next: {
    phase: CognitivePhaseId;
    label: string;
    previousPhase?: CognitivePhaseId;
    reason: PhaseTransitionReason;
  }): void;
  /** 为真时锁定当前认知阶段，禁止通过 switchPhase 切态（用于专职隔离子代理）。 */
  lockPhase?: boolean;
}

/** 对 adapted 兼容态外部/用户 Skill 自动前置当前模式的工具映射桥。 */
export function renderAdaptedSkillBody(
  compatToolMap: readonly string[] | undefined,
  loaded: LoadedSkill,
): string {
  if (loaded.compat !== "adapted") return loaded.body;
  return `${renderCompatBridge(loaded.name, compatToolMap, loaded.allowedTools)}\n\n---\n\n${loaded.body}`;
}

export type UniversalToolModeSpec = Pick<
  ModeAgentSpec,
  "mode" | "compatToolMap" | "canvasFocusParams" | "phases" | "resolveTask"
>;

export function createUniversalTools(
  spec: UniversalToolModeSpec,
  hooks?: UniversalToolHooks,
): ToolDefinition[] {
  const selection = hooks?.referenceSelection ?? {};
  let currentTask = hooks?.route;
  const skillLoadTool = defineTool({
    name: "skill_load",
    description:
      "渐进式加载指定 Skill 的操作手册（Level 2 SKILL.md，可选叠加风格包）或细分参考文档（Level 3 references/*.md）。",
    roles: [...AGENT_ROLES],
    readonly: true,
    maxResultChars: 28_000,
    params: obj({
      skillId: desc(str({ min: 1, max: 80 }), "Skill id 或能力槽位命令名"),
      genre: opt(
        desc(str({ min: 1, max: 100 }), "仅在没有作品题材记录且需要对照材料时提供作者指定的题材"),
      ),
      reference: opt(
        desc(
          str({ min: 1, max: 120 }),
          "可选：Level 3 参考文件名（不带 references/ 前缀，以系统清单中列出的 references 为准）",
        ),
      ),
      sections: opt(
        desc(
          arr(str({ min: 1, max: 120 }), { max: 12 }),
          "可选：只截取指定的二级标题段落（如 ['节奏红线', '爽点设计']）",
        ),
      ),
      includeStylePack: opt(
        desc(bool, "可选：加载 SKILL.md 时是否自动叠加作品绑定的风格包（默认 true）"),
      ),
      switchPhase: opt(
        desc(
          bool,
          "可选：目标技能属于另一认知阶段时显式切换阶段（默认 false，遵守单阶段清场隔离）",
        ),
      ),
    }),
    async run(input, ctx) {
      if (!ctx.skillRoots) {
        throw new AppError("input.invalid", "当前上下文未配置技能目录");
      }
      let commitSwitch: (() => void) | undefined;
      let switchedToPhase: CognitivePhaseId | undefined;
      const activePolicy = findPhasePolicy(
        spec.phases,
        hooks?.getActivePhase?.() ?? spec.phases?.defaultPhase,
      );
      const resolved = await resolveTaskSlot(spec, input.skillId, ctx.skillRoots);
      const { slot, command, task } = resolved;
      let effective = activePolicy;
      if (activePolicy) {
        const resolvedId = slot?.id ?? input.skillId;
        const resolvedCmd = slot?.command ?? input.skillId;
        const skillBlocked = isSkillBlockedInPhase(
          activePolicy,
          resolvedId,
          resolvedCmd,
          slot?.phase,
          spec.phases,
        );
        const refBlocked = isReferenceBlockedInPhase(activePolicy, input.reference);
        const targetPolicy = resolvePhaseForSkill(spec.phases, resolvedId, slot?.phase);
        if (
          skillBlocked ||
          refBlocked ||
          (input.switchPhase && targetPolicy && targetPolicy.id !== activePolicy.id)
        ) {
          const canSwitch =
            input.switchPhase === true &&
            !hooks?.lockPhase &&
            Boolean(targetPolicy) &&
            targetPolicy?.id !== activePolicy.id &&
            !isSkillBlockedInPhase(
              targetPolicy,
              resolvedId,
              resolvedCmd,
              slot?.phase,
              spec.phases,
            ) &&
            !isReferenceBlockedInPhase(targetPolicy, input.reference);
          if (canSwitch && targetPolicy) {
            effective = targetPolicy;
            switchedToPhase = targetPolicy.id;
            commitSwitch = () =>
              hooks?.onPhaseChanged?.({
                phase: targetPolicy.id,
                label: targetPolicy.label,
                previousPhase: activePolicy.id,
                reason: "switch",
              });
          } else {
            return {
              blockedByPhase: true,
              activePhase: activePolicy.id,
              activePhaseLabel: activePolicy.label,
              requestedSkillId: resolvedId,
              ...(input.reference ? { requestedReference: input.reference } : {}),
              ...(targetPolicy
                ? { targetPhase: targetPolicy.id, targetPhaseLabel: targetPolicy.label }
                : {}),
              suggestion: hooks?.lockPhase
                ? `当前专职代理锁定在「${activePolicy.label}」，严禁混载跨阶段手册或参考。`
                : `当前处于「${activePolicy.label}」，禁止混载跨阶段手册或参考；请先完成当前阶段工作，确需切态时在 skill_load 显式传 switchPhase: true。`,
            };
          }
        }
      }
      const restriction = switchedToPhase ? task : (currentTask ?? task);
      const blocked = (suggestion: string) => ({
        blockedByPhase: true,
        activePhase: effective?.id,
        requestedSkillId: input.skillId,
        requestedReference: input.reference,
        suggestion,
      });
      if (restriction && task && task.id !== restriction.id && !input.reference)
        return blocked("请按本轮任务的交付范围完成当前步骤。");
      if (input.reference) {
        const key = canonicalReference(input.reference);
        const exclusive = effective?.exclusiveReferences?.includes(key);
        if (
          !taskAllowsReference(restriction, key, effective) ||
          (spec.resolveTask &&
            slot?.source === "builtin" &&
            !slot.references.some((ref) => canonicalReference(ref) === key))
        )
          return blocked("当前任务未声明此参考资料。");
        if (
          exclusive &&
          ((selection.selected && selection.selected !== key) ||
            (effective?.allowReference &&
              !(await effective.allowReference(key, hooks?.target, input.genre))))
        )
          return blocked("仅允许一篇异题材对照。请核实本书题材，未知时不取样章。");
        const ref = await readSkillReference(spec.mode, command, input.reference, ctx.skillRoots, {
          ...(input.sections ? { sections: input.sections } : {}),
        });
        ctx.signal?.throwIfAborted();
        if (exclusive) {
          if (selection.selected && selection.selected !== key)
            return blocked("本次审读已选定对照材料。");
          selection.selected = key;
        }
        currentTask = restriction;
        commitSwitch?.();
        return {
          skillId: ref.skillId,
          reference: ref.reference,
          ...(switchedToPhase ? { switchedToPhase } : {}),
          content: ref.text,
          ...(ref.omitted.length ? { omitted: ref.omitted } : {}),
        };
      }
      const stylePack = input.includeStylePack === false ? undefined : ctx.stylePack;
      const loaded = await loadTaskSkill(spec, resolved, ctx.skillRoots, effective, {
        ...(stylePack ? { stylePack } : {}),
        ...(input.sections ? { sections: input.sections } : {}),
      });
      ctx.signal?.throwIfAborted();
      currentTask = restriction;
      commitSwitch?.();
      hooks?.onSkillLoaded?.(loaded.id, loaded.name);
      return {
        skillId: loaded.id,
        name: loaded.name,
        source: loaded.source,
        compat: loaded.compat,
        references: loaded.references.filter((ref) =>
          taskAllowsReference(restriction, ref, effective),
        ),
        ...(switchedToPhase ? { switchedToPhase } : {}),
        ...(loaded.appliedStyle ? { appliedStyle: loaded.appliedStyle } : {}),
        ...(loaded.omitted.length ? { omitted: loaded.omitted } : {}),
        content: renderAdaptedSkillBody(spec.compatToolMap, loaded),
      };
    },
  });

  const subagentRunTool = defineTool({
    name: "subagent_run",
    description:
      "委派一位专家子代理在独立上下文中完成专项工作并返回精炼摘要；drafter 支持 branches 共享前缀多路线并行起草。",
    roles: ["lead"],
    readonly: false,
    hostOnly: true,
    maxResultChars: 16_000,
    params: obj({
      kind: desc(
        lit(...SUBAGENT_KINDS),
        "子代理角色：researcher / reviewer / drafter / extractor / planner",
      ),
      task: desc(str({ min: 1, max: 4000 }), "明确的任务目标、目标章节 id 与交付标准"),
      skillIds: opt(
        desc(
          arr(str({ min: 1, max: 80 }), { max: 4 }),
          "可选：为子代理预加载并冻结进前缀的 Skill id 列表",
        ),
      ),
      sharedContext: opt(
        desc(str({ max: 16000 }), "可选：给子代理的共享背景材料与约束（多路线并行时仅写一次缓存）"),
      ),
      maxRounds: opt(desc(int({ min: 1, max: 16 }), "可选：子代理最大工具轮次")),
      branches: opt(
        desc(
          arr(
            obj({
              id: desc(str({ min: 1, max: 40 }), "分支 id（如 route-a）"),
              label: desc(str({ min: 1, max: 40 }), "路线标签（如 路线A-强冲突）"),
              directive: desc(str({ min: 1, max: 2000 }), "该路线的差异化方向指令"),
            }),
            { max: 3 },
          ),
          "可选（仅 drafter）：共享前缀多路线并行起草分支清单",
        ),
      ),
    }),
    async run(input, ctx) {
      if (!ctx.host) {
        throw new AppError("gate.denied", "当前宿主不支持子代理委派");
      }
      const res = await ctx.host.spawnSubagent({
        kind: input.kind,
        task: input.task,
        ...(input.skillIds ? { skillIds: input.skillIds } : {}),
        ...(input.sharedContext ? { sharedContext: input.sharedContext } : {}),
        ...(input.maxRounds !== undefined ? { maxRounds: input.maxRounds } : {}),
        ...(input.branches ? { branches: input.branches } : {}),
      });
      return {
        subagent: {
          kind: res.kind,
          ...(res.title ? { title: res.title } : {}),
          ...(res.status ? { status: res.status } : {}),
          summary: res.summary,
          ...(res.branches ? { branches: res.branches } : {}),
          ...(res.artifacts.length ? { artifacts: res.artifacts } : {}),
          ...(res.proposals?.length ? { proposals: res.proposals } : {}),
          cacheHitRate: res.cacheHitRate,
          tokens: totalUsageTokens(res.usage),
        },
      };
    },
  });

  const focusFields = spec.canvasFocusParams ?? [];
  const focusShape: Record<string, Parser<string | undefined>> = {};
  const sourceChoices: [string, ...string[]] = ["split"];
  for (const field of focusFields) {
    focusShape[field.key] = opt(desc(str({ max: 120 }), field.description));
    if (!sourceChoices.includes(field.key)) sourceChoices.push(field.key);
  }
  focusShape.source = opt(desc(lit(...sourceChoices), "画布视图模式（split 为左右对照）"));

  const canvasFocusTool = defineTool({
    name: "canvas_focus",
    description: "引导界面中栏画布跳转到指定目标或对照视图。",
    roles: ["lead"],
    readonly: false,
    hostOnly: true,
    params: obj(focusShape),
    async run(input, ctx) {
      if (!ctx.host) {
        throw new AppError("gate.denied", "当前宿主不支持画布跳转");
      }
      const focus: Record<string, string> = {};
      for (const [key, value] of Object.entries(input)) {
        if (typeof value === "string" && value) focus[key] = value;
      }
      if (Object.keys(focus).length === 0) {
        throw new AppError(
          "input.invalid",
          `canvas_focus 至少需要指定 ${Object.keys(focusShape).join("、")} 之一`,
        );
      }
      ctx.host.navigate(focus);
      return { navigated: focus };
    },
  });

  const checkpointTool = defineTool({
    name: "session_checkpoint",
    description:
      "长程多步任务中记录阶段性复述检查点（已完成项、当前目标、下一步），防止上下文注意力漂移。",
    roles: ["lead"],
    readonly: true,
    params: obj({
      goal: desc(str({ min: 1, max: 500 }), "当前主目标"),
      completed: desc(arr(str({ min: 1, max: 300 }), { max: 12 }), "已完成步骤"),
      nextSteps: desc(arr(str({ min: 1, max: 300 }), { max: 12 }), "接下来要执行的步骤"),
      blockers: opt(desc(arr(str({ min: 1, max: 300 }), { max: 6 }), "可选：阻塞项或风险")),
    }),
    async run(input) {
      return {
        checkpoint: {
          goal: input.goal,
          completed: input.completed,
          nextSteps: input.nextSteps,
          ...(input.blockers?.length ? { blockers: input.blockers } : {}),
        },
      };
    },
  });

  return [skillLoadTool, subagentRunTool, canvasFocusTool, checkpointTool];
}
