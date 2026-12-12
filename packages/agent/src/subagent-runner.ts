/**
 * 专家子代理运行器（编排层）：
 *  - 按确定性码点排序去重预加载 skillIds，并通过 buildSharedPrefixSystem 拼装冻结共享前缀；
 *  - 支持 Shared-Prefix Fan-Out（多路线并行）：分支 0 率先起跑预热 KV-Cache，
 *    其余分支共享同一 gateway scope（严格遵守 perRunConcurrency）与完全一致的 system + tools 前缀；
 *  - 收集并向上透传子代理生成的 artifacts 与 proposals（如 extractor 产出的设定集提案卡）。
 */
import {
  addAgentUsage,
  buildSharedPrefixSystem,
  computeCacheTelemetry,
  emptyAgentUsage,
  type ModeAgentSpec,
  type ModeTarget,
  type StagedArtifactNotice,
  type SubagentBranchOutcome,
  type SubagentSpawnRequest,
  type SubagentSpawnResult,
} from "@zhizhang/core/agent";
import type { Clock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import type { ConcurrencyLimiter } from "@zhizhang/core/model";
import { listSkills, loadSkill, pickSkillFromSlot, type SkillRoots } from "@zhizhang/core/skills";
import type { ModelTier, ToolCtx } from "@zhizhang/core/tool";
import type { SessionEvent, SubagentBranchView, SubagentTraceView } from "./contracts.js";
import { buildPhaseDirectiveBlock, isSkillBlockedInPhase, resolveSubagentPhase } from "./phase.js";
import { totalUsageTokens } from "./round.js";
import {
  runSubagentBranch,
  type BranchRunResult,
  type SubagentBinding,
} from "./subagent-branch.js";
import { toolSpecs } from "./tools.js";
import type { AssistantPort } from "./types.js";
import { createUniversalTools, renderAdaptedSkillBody } from "./universal-tools.js";

/** 分支 0 首流事件到达（TTFT，已完成 prefill 写入缓存）立即唤醒其余分支；8s 兜底防长时间卡住。 */
const DEFAULT_FANOUT_STAGGER_MS = 8_000;

export interface SubagentRunnerDeps<TTarget extends ModeTarget = ModeTarget> {
  clock: Clock;
  limiter(): ConcurrencyLimiter;
  port(): AssistantPort;
  bindingForTier(tier: ModelTier, targetPath: string): SubagentBinding;
  modeSpec(mode: string): ModeAgentSpec;
  skillRoots(mode: string): SkillRoots;
  baseToolCtx(target: TTarget): ToolCtx;
  nextId(prefix: string): string;
  keyOf(target: TTarget): string;
  staggerMs?: number;
}

export interface RunSubagentContext<TTarget extends ModeTarget = ModeTarget> {
  target: TTarget;
  conversationId: string;
  frozenAnchor: string;
  signal: AbortSignal;
  emit(event: SessionEvent): void;
  onTraceUpdate(trace: SubagentTraceView): void;
  onArtifactStaged(artifact: StagedArtifactNotice): void;
}

export interface SubagentRunner<TTarget extends ModeTarget = ModeTarget> {
  run(runCtx: RunSubagentContext<TTarget>, req: SubagentSpawnRequest): Promise<SubagentSpawnResult>;
}

function summarizeText(text: string, max = 320): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

function sortUnique(items: readonly string[] | undefined): string[] {
  if (!items?.length) return [];
  return [...new Set(items)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function createSubagentRunner<TTarget extends ModeTarget = ModeTarget>(
  deps: SubagentRunnerDeps<TTarget>,
): SubagentRunner<TTarget> {
  const execDeps = {
    clock: deps.clock,
    limiter: deps.limiter,
    port: deps.port,
    nextId: deps.nextId,
  };

  return {
    async run(
      runCtx: RunSubagentContext<TTarget>,
      req: SubagentSpawnRequest,
    ): Promise<SubagentSpawnResult> {
      const spec = deps.modeSpec(runCtx.target.mode);
      const roleCfg = spec.subagents(runCtx.target)[req.kind];
      if (!roleCfg) {
        throw new AppError("input.invalid", `当前模式不支持子代理：${req.kind}`, {
          kind: req.kind,
        });
      }
      const binding = deps.bindingForTier(roleCfg.tier, runCtx.target.path);
      const resolvedStylePack = await spec.resolveStylePack?.(runCtx.target).catch(() => undefined);
      const baseCtx: ToolCtx = {
        ...deps.baseToolCtx(runCtx.target),
        sessionId: runCtx.conversationId,
        ...(resolvedStylePack ? { stylePack: resolvedStylePack } : {}),
      };
      const roots = deps.skillRoots(runCtx.target.mode);
      const subPhase = resolveSubagentPhase(spec.phases, roleCfg);

      const skillSections: string[] = [];
      const missingSkills: string[] = [];
      const blockedSkills: string[] = [];
      let targetSkillIds = sortUnique(req.skillIds);
      if (req.skillIds === undefined) {
        const available = await listSkills(runCtx.target.mode, roots).catch(() => []);
        const candidates = available.filter((s) => s.defaultSubagent === req.kind);
        const slotKeys = [
          ...new Set(candidates.map((s) => (s.command || s.id).trim().toLowerCase())),
        ];
        const winners: string[] = [];
        for (const slot of slotKeys) {
          const winner = pickSkillFromSlot(candidates, slot);
          if (winner) winners.push(winner.id);
        }
        targetSkillIds = sortUnique(winners);
      }
      for (const skillId of targetSkillIds) {
        if (isSkillBlockedInPhase(subPhase, skillId)) {
          blockedSkills.push(skillId);
          continue;
        }
        const loaded = await loadSkill(runCtx.target.mode, skillId, roots, {
          ...(baseCtx.stylePack ? { stylePack: baseCtx.stylePack } : {}),
        }).catch(() => undefined);
        if (loaded) {
          if (isSkillBlockedInPhase(subPhase, loaded.id, loaded.command)) {
            blockedSkills.push(loaded.id);
            continue;
          }
          const body = renderAdaptedSkillBody(spec.compatToolMap, loaded);
          skillSections.push(`## 已加载技能：${loaded.name} (${loaded.id})\n${body}`);
        } else if (req.skillIds && req.skillIds.length > 0) {
          missingSkills.push(skillId);
        }
      }

      const sharedSystem = buildSharedPrefixSystem([
        roleCfg.systemPrompt,
        subPhase ? buildPhaseDirectiveBlock(subPhase) : undefined,
        runCtx.frozenAnchor ? `## 作品冻结锚点\n${runCtx.frozenAnchor}` : undefined,
        ...skillSections,
        blockedSkills.length > 0
          ? `## 阶段清场提示\n当前专职代理处于「${subPhase?.label ?? ""}」，已自动屏蔽跨阶段技能：${blockedSkills.join("、")}。`
          : undefined,
        missingSkills.length > 0
          ? `## 技能加载提示\n以下请求的技能未找到，请按可用工具与通用规范完成任务：${missingSkills.join("、")}`
          : undefined,
        req.sharedContext ? `## 共享任务上下文\n${req.sharedContext}` : undefined,
      ]);

      const allowedSet = new Set(roleCfg.allowedTools);
      const universal = createUniversalTools(spec, {
        onSkillLoaded: (skillId, title) =>
          runCtx.emit({ type: "skill_loaded", skillId, title, fromSubagent: req.kind }),
        getActivePhase: () => subPhase?.id,
        lockPhase: Boolean(subPhase),
      }).filter((t) => t.name !== "subagent_run");
      const subTools = [...spec.tools(req.kind, runCtx.target), ...universal].filter((t) =>
        allowedSet.has(t.name),
      );
      const specs = toolSpecs(subTools);

      const traceId = deps.nextId("sub");
      const reqBranches = req.branches;
      const isFanOut = Boolean(reqBranches && reqBranches.length >= 2);
      const branchViews: SubagentBranchView[] | undefined = isFanOut
        ? reqBranches?.map((b) => ({ label: b.label, status: "running" as const }))
        : undefined;

      const trace: SubagentTraceView = {
        id: traceId,
        kind: req.kind,
        title: `${roleCfg.title}${isFanOut ? `（${reqBranches?.length ?? 0} 路并行）` : ""}`,
        status: "running",
        stream: "",
        ...(subPhase ? { cognitivePhase: subPhase.id } : {}),
        ...(branchViews ? { branches: branchViews } : {}),
      };
      runCtx.onTraceUpdate({ ...trace });
      runCtx.emit({ type: "subagent", phase: "start", trace: { ...trace } });

      const scope = `${deps.keyOf(runCtx.target)}:sub:${traceId}`;
      const thinking = roleCfg.thinking ?? binding.thinking;
      const maxRounds = req.maxRounds ?? roleCfg.maxRounds;

      const toolCtxWithStage: ToolCtx = {
        ...baseCtx,
        host: baseCtx.host
          ? {
              ...baseCtx.host,
              stageArtifact(artifact) {
                runCtx.onArtifactStaged(artifact);
                baseCtx.host?.stageArtifact(artifact);
              },
            }
          : undefined,
      };

      let outcomes: BranchRunResult[];
      if (isFanOut && reqBranches) {
        const staggerMs = deps.staggerMs ?? DEFAULT_FANOUT_STAGGER_MS;
        let resolveWarmup: () => void = () => undefined;
        const warmed = new Promise<void>((resolve) => {
          resolveWarmup = resolve;
        });

        outcomes = await Promise.all(
          reqBranches.map(async (item, idx): Promise<BranchRunResult> => {
            if (idx > 0 && staggerMs > 0) {
              const sleepCtrl = new AbortController();
              const waitSignal = AbortSignal.any([runCtx.signal, sleepCtrl.signal]);
              try {
                await Promise.race([
                  warmed,
                  deps.clock.sleep(staggerMs, waitSignal).catch(() => undefined),
                ]);
              } finally {
                sleepCtrl.abort();
              }
            }
            if (runCtx.signal.aborted) {
              return {
                branchId: item.id,
                label: item.label,
                text: "",
                ok: false,
                usage: emptyAgentUsage(),
                artifacts: [],
                proposals: [],
                error: "子代理任务已取消",
              };
            }
            const outcome = await runSubagentBranch(execDeps, {
              branchId: item.id,
              label: item.label,
              prompt: `任务目标：${req.task}\n\n【本路线差异化指令 — ${item.label}】\n${item.directive}`,
              tier: roleCfg.tier,
              binding,
              thinking,
              system: sharedSystem,
              tools: subTools,
              specs,
              maxRounds,
              sessionId: `${runCtx.conversationId}:fanout:${req.kind}`,
              scope,
              toolCtx: toolCtxWithStage,
              signal: runCtx.signal,
              onFirstActivity: idx === 0 ? resolveWarmup : undefined,
            });
            if (trace.branches && trace.branches[idx] && !runCtx.signal.aborted) {
              const firstCand = outcome.artifacts.find((a) => a.kind === "candidate");
              trace.branches[idx] = {
                label: item.label,
                status: outcome.ok ? "done" : "failed",
                summary: summarizeText(outcome.error ?? outcome.text, 140),
                ...(firstCand ? { candidateId: firstCand.id, artifactId: firstCand.id } : {}),
              };
              runCtx.onTraceUpdate({ ...trace, branches: [...trace.branches] });
              runCtx.emit({
                type: "subagent",
                phase: "delta",
                trace: { ...trace, branches: [...trace.branches] },
              });
            }
            return outcome;
          }),
        );
      } else {
        const soloBranch = reqBranches?.[0];
        const soloPrompt = soloBranch
          ? `任务目标：${req.task}\n\n【本路线方向指令 — ${soloBranch.label}】\n${soloBranch.directive}`
          : `任务目标：${req.task}`;
        let streamedChars = 0;
        const single = await runSubagentBranch(execDeps, {
          branchId: soloBranch?.id ?? "main",
          label: soloBranch?.label ?? roleCfg.title,
          prompt: soloPrompt,
          tier: roleCfg.tier,
          binding,
          thinking,
          system: sharedSystem,
          tools: subTools,
          specs,
          maxRounds,
          sessionId: `${runCtx.conversationId}:sub:${req.kind}`,
          scope,
          toolCtx: toolCtxWithStage,
          signal: runCtx.signal,
          onDelta(delta) {
            trace.stream = `${trace.stream ?? ""}${delta}`.slice(-1200);
            streamedChars += delta.length;
            if (streamedChars >= 40) {
              streamedChars = 0;
              runCtx.onTraceUpdate({ ...trace });
              runCtx.emit({ type: "subagent", phase: "delta", trace: { ...trace } });
            }
          },
          onReset() {
            trace.stream = "";
            streamedChars = 0;
            runCtx.onTraceUpdate({ ...trace });
            runCtx.emit({ type: "subagent", phase: "delta", trace: { ...trace } });
          },
        });
        outcomes = [single];
      }

      let totalUsage = emptyAgentUsage();
      const allArtifacts: StagedArtifactNotice[] = [];
      const allProposals: unknown[] = [];
      for (const item of outcomes) {
        totalUsage = addAgentUsage(totalUsage, item.usage);
        allArtifacts.push(...item.artifacts);
        allProposals.push(...item.proposals);
      }

      const telemetry = computeCacheTelemetry(totalUsage);
      const anyOk = outcomes.some((o) => o.ok);
      const cancelled = runCtx.signal.aborted;
      const finalStatus: SubagentTraceView["status"] = cancelled
        ? "cancelled"
        : anyOk
          ? "done"
          : "failed";

      const branchOutcomes: SubagentBranchOutcome[] | undefined = isFanOut
        ? outcomes.map((o) => ({
            branchId: o.branchId,
            label: o.label,
            summary: o.error ? `失败：${o.error}` : summarizeText(o.text, 400),
            artifacts: o.artifacts,
            ...(o.proposals.length ? { proposals: o.proposals } : {}),
            usage: o.usage,
            ok: o.ok,
            ...(o.error ? { error: o.error } : {}),
          }))
        : undefined;

      const rawSummary = isFanOut
        ? outcomes
            .map(
              (o) => `【${o.label}】${o.error ? `失败（${o.error}）` : summarizeText(o.text, 240)}`,
            )
            .join("\n")
        : outcomes[0]?.error
          ? `子代理执行失败：${outcomes[0].error}`
          : outcomes[0]?.text || "子代理已完成，未输出文本。";
      // 结构化限长 summary，确保 subagent_run 的 16K 工具输出裁剪永不截断 JSON 导致卡片/提案丢失
      const summary =
        rawSummary.length > 8_000
          ? `${rawSummary.slice(0, 8_000)}\n…（摘要过长已截断，完整结果见已暂存产物）`
          : rawSummary;

      const doneTrace: SubagentTraceView = {
        ...trace,
        status: finalStatus,
        summary: summarizeText(summary, 260),
        stream: undefined,
        cacheHitRate: telemetry.hitRate,
        tokens: totalUsageTokens(totalUsage),
      };
      runCtx.onTraceUpdate(doneTrace);
      runCtx.emit({ type: "subagent", phase: "end", trace: doneTrace });

      if (cancelled) throw new AppError("run.stopped", "子代理任务已取消");

      return {
        kind: req.kind,
        title: trace.title,
        status: finalStatus,
        summary,
        ...(branchOutcomes ? { branches: branchOutcomes } : {}),
        artifacts: allArtifacts,
        ...(allProposals.length ? { proposals: allProposals } : {}),
        usage: totalUsage,
        cacheHitRate: telemetry.hitRate,
      };
    },
  };
}
