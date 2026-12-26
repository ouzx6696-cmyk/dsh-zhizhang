/**
 * 模式无关的认知阶段隔离引擎（纯函数层）：
 *  - 根据显式请求、/skill 技能命令、活跃分支持久化状态或模式默认阶段解析当前认知阶段；
 *  - 执行单阶段手册清场（拦截跨阶段 skill_load 与参考文档混载，避免污染创作认知）；
 *  - 生成注入 Tier-3（用户消息尾部）或子代理共享前缀的阶段指令块，绝不修改 Tier 0/1 KV-Cache。
 */
import type {
  CognitivePhaseId,
  CognitivePhasePolicy,
  CognitivePhaseSpec,
  SubagentRoleConfig,
} from "@zhizhang/core/agent";
import { isRecord } from "@zhizhang/core/schema";

export type PhaseTransitionReason = "explicit" | "skill" | "switch" | "bounce_back" | "default";

const MAX_REVISION_SCOPES = 16;

function normalizeToken(value: string | undefined): string {
  return (value ?? "").trim().replace(/^\/+/, "").toLowerCase();
}

export function findPhasePolicy(
  spec: CognitivePhaseSpec | undefined,
  phaseId: CognitivePhaseId | undefined,
): CognitivePhasePolicy | undefined {
  if (!spec || !phaseId) return undefined;
  const target = normalizeToken(phaseId);
  if (!target) return undefined;
  return spec.phases.find((p) => normalizeToken(p.id) === target);
}

export function resolvePhaseForSkill(
  spec: CognitivePhaseSpec | undefined,
  skillIdOrCommand: string | undefined,
  declaredPhase?: CognitivePhaseId,
): CognitivePhasePolicy | undefined {
  if (!spec) return undefined;
  if (declaredPhase) {
    const direct = findPhasePolicy(spec, declaredPhase);
    if (direct) return direct;
  }
  const needle = normalizeToken(skillIdOrCommand);
  if (!needle) return undefined;
  if (spec.resolvePhaseForSkill) {
    const resolved = findPhasePolicy(spec, spec.resolvePhaseForSkill(needle));
    if (resolved) return resolved;
  }
  return spec.phases.find((p) => (p.skillIds ?? []).some((id) => normalizeToken(id) === needle));
}

export interface TurnPhaseResolution {
  policy?: CognitivePhasePolicy;
  previousPhase?: CognitivePhaseId;
  changed: boolean;
  reason?: PhaseTransitionReason;
}

export function resolveTurnPhase(opts: {
  spec?: CognitivePhaseSpec;
  requestedPhase?: CognitivePhaseId;
  skillCommand?: string;
  skillDeclaredPhase?: CognitivePhaseId;
  currentPhase?: CognitivePhaseId;
}): TurnPhaseResolution {
  const { spec } = opts;
  if (!spec || spec.phases.length === 0) {
    return { changed: false };
  }
  const prevPolicy = findPhasePolicy(spec, opts.currentPhase);
  const previousPhase = prevPolicy?.id;

  if (opts.requestedPhase) {
    const explicit = findPhasePolicy(spec, opts.requestedPhase);
    if (explicit) {
      const changed = explicit.id !== previousPhase;
      return {
        policy: explicit,
        ...(previousPhase ? { previousPhase } : {}),
        changed,
        ...(changed ? { reason: "explicit" as const } : {}),
      };
    }
  }

  if (opts.skillCommand || opts.skillDeclaredPhase) {
    const bySkill = resolvePhaseForSkill(spec, opts.skillCommand, opts.skillDeclaredPhase);
    if (bySkill) {
      const changed = bySkill.id !== previousPhase;
      return {
        policy: bySkill,
        ...(previousPhase ? { previousPhase } : {}),
        changed,
        ...(changed ? { reason: "skill" as const } : {}),
      };
    }
  }

  if (prevPolicy) {
    return {
      policy: prevPolicy,
      previousPhase,
      changed: false,
    };
  }

  const fallback = findPhasePolicy(spec, spec.defaultPhase);
  if (fallback) {
    return {
      policy: fallback,
      changed: true,
      reason: "default",
    };
  }

  return { changed: false };
}

export function isSkillBlockedInPhase(
  policy: CognitivePhasePolicy | undefined,
  skillId: string,
  skillCommand?: string,
  declaredPhase?: string,
  spec?: CognitivePhaseSpec,
): boolean {
  if (
    policy &&
    declaredPhase &&
    policy.id !== declaredPhase &&
    (policy.privateHistory || findPhasePolicy(spec, declaredPhase)?.privateHistory)
  )
    return true;
  if (!policy?.blockedSkillIds?.length) return false;
  const targets = [normalizeToken(skillId), normalizeToken(skillCommand)].filter(Boolean);
  if (targets.length === 0) return false;
  const blocked = new Set(policy.blockedSkillIds.map(normalizeToken).filter(Boolean));
  return targets.some((t) => blocked.has(t));
}

export function canonicalReference(reference: string): string {
  const key = reference
    .trim()
    .replace(/\\/g, "/")
    .toLowerCase()
    .replace(/^\.\/+/, "")
    .replace(/^references\/+/, "");
  return key.endsWith(".md") ? key : `${key}.md`;
}

export function isReferenceBlockedInPhase(
  policy: CognitivePhasePolicy | undefined,
  reference: string | undefined,
): boolean {
  if (!policy?.blockedReferences?.length || !reference?.trim()) return false;
  const normRef = canonicalReference(reference);
  if (normRef.split("/").includes("..")) return true;
  return policy.blockedReferences.some((pattern) => {
    const normPat = pattern
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "")
      .toLowerCase();
    if (!normPat) return false;
    if (normPat.endsWith("*")) {
      return normRef.startsWith(normPat.slice(0, -1).replace(/^references\/+/, ""));
    }
    return normRef === normPat || normRef.endsWith(`/${normPat}`) || normRef.includes(normPat);
  });
}

export function resolveSubagentPhase(
  spec: CognitivePhaseSpec | undefined,
  roleCfg: Pick<SubagentRoleConfig, "kind" | "phase">,
): CognitivePhasePolicy | undefined {
  if (!spec) return undefined;
  if (roleCfg.phase) {
    const direct = findPhasePolicy(spec, roleCfg.phase);
    if (direct) return direct;
  }
  return spec.phases.find((p) => p.subagentKinds?.includes(roleCfg.kind));
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildPhaseDirectiveBlock(
  policy: CognitivePhasePolicy,
  opts?: {
    previousPhaseLabel?: string;
    reason?: PhaseTransitionReason;
    compact?: boolean;
  },
): string {
  if (opts?.compact) {
    return `<cognitive_phase id="${escapeAttr(policy.id)}" label="${escapeAttr(policy.label)}">当前保持「${policy.label}」认知隔离；${policy.directive}</cognitive_phase>`;
  }
  const lines: string[] = [];
  if (opts?.previousPhaseLabel) {
    const transitionLabel = opts.reason === "bounce_back" ? "跨阶段回跳" : "阶段切换";
    lines.push(`【${transitionLabel}】已由「${opts.previousPhaseLabel}」切入「${policy.label}」。`);
  } else {
    lines.push(`【当前认知阶段：${policy.label}（${policy.id}）】`);
  }
  lines.push(policy.directive);
  if (policy.blockedSkillIds?.length) {
    lines.push(
      `清场隔离：本阶段禁止混载技能 ${policy.blockedSkillIds.join("、")}（若确需切阶段，完成当前步后在 skill_load 显式传 switchPhase: true）。`,
    );
  }
  if (policy.bounceBackHint?.trim()) {
    lines.push(`跨阶段回跳：${policy.bounceBackHint.trim()}`);
  }
  if (policy.maxRevisionRounds !== undefined && policy.maxRevisionRounds > 0) {
    lines.push(
      `审改止损上限：单对象最多执行 ${policy.maxRevisionRounds} 轮定点审改并复检；复检后若有误报请说明原因，若有残余真病如实交代，严禁无限追修。`,
    );
  }
  return `<cognitive_phase id="${escapeAttr(policy.id)}" label="${escapeAttr(policy.label)}">\n${lines.join("\n")}\n</cognitive_phase>`;
}

export function parsePhaseTag(text: string): CognitivePhaseId | undefined {
  let last: CognitivePhaseId | undefined;
  for (const match of text.matchAll(/<cognitive_phase\b[^>]*\bid="([^"]+)"/g)) {
    if (match[1]?.trim()) last = match[1].trim();
  }
  return last;
}

export function normalizeRevisionRounds(raw: unknown): Record<string, number> | undefined {
  if (!isRecord(raw)) return undefined;
  const entries: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (!k.trim() || typeof v !== "number" || !Number.isInteger(v) || v < 0) continue;
    entries.push([k.trim(), v]);
  }
  if (entries.length === 0) return undefined;
  const trimmed = entries.slice(-MAX_REVISION_SCOPES);
  const out: Record<string, number> = {};
  for (const [k, v] of trimmed) out[k] = v;
  return out;
}

export function bumpRevisionRound(
  current: Readonly<Record<string, number>> | undefined,
  scope: string,
): { map: Record<string, number>; round: number } {
  const cleanScope = scope.trim() || "current";
  const next: Record<string, number> = { ...(current ?? {}) };
  const round = (next[cleanScope] ?? 0) + 1;
  delete next[cleanScope];
  next[cleanScope] = round;
  const keys = Object.keys(next);
  if (keys.length > MAX_REVISION_SCOPES) {
    for (const drop of keys.slice(0, keys.length - MAX_REVISION_SCOPES)) {
      delete next[drop];
    }
  }
  return { map: next, round };
}
