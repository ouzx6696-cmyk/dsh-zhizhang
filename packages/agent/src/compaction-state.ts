/**
 * 结构化对话压缩账单与跨会话交接胶囊（纯函数层）：
 *  - 阶段 1（零模型确定性抽取）：回收 loadedSkills、沙箱产物 ID、待决提案 ID 与最新 checkpoint；
 *  - 阶段 2（增量合并）：新优先保留（keep-newest）避免长篇超过 16 条后静默丢失新决策；
 *  - 规范渲染与磁盘安全解析：产出结构化 Markdown 账单与 <=400 字跨会话 Handoff 胶囊。
 */
import type { CognitivePhaseId } from "@zhizhang/core/agent";
import { isRecord } from "@zhizhang/core/schema";
import { parsePhaseTag } from "./phase.js";
import type { AgentMessage } from "./types.js";

export interface LoadedSkillEntry {
  skillId: string;
  stylePack?: string;
  references: string[];
}

export interface CompactionArtifactEntry {
  kind: string;
  id: string;
  chapterId?: string;
  title: string;
  status?: string;
}

export interface CompactionProposalEntry {
  id: string;
  kind: string;
  title: string;
}

export interface CompactionCheckpoint {
  goal: string;
  completed: string[];
  nextSteps: string[];
  blockers?: string[];
}

export interface StructuredCompactionState {
  version: 1;
  epoch: number;
  activeTask: string;
  scopeSummary: string;
  cognitivePhase?: CognitivePhaseId;
  loadedSkills: LoadedSkillEntry[];
  lockedDecisions: string[];
  stagedArtifacts: CompactionArtifactEntry[];
  pendingProposals: CompactionProposalEntry[];
  continuityFacts: string[];
  checkpoint?: CompactionCheckpoint;
  openNextSteps: string[];
}

export interface DeterministicFacts {
  cognitivePhase?: CognitivePhaseId;
  loadedSkills: LoadedSkillEntry[];
  stagedArtifacts: CompactionArtifactEntry[];
  pendingProposals: CompactionProposalEntry[];
  checkpoint?: CompactionCheckpoint;
}

function strVal(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strArr(v: unknown, max = 16): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    const s = strVal(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 新优先去重合并（keep-newest）：
 * - 去重后按时间先后排列，总条数超过 max 时优先淘汰最早的陈旧条目，确保新决策/新事实永不被静默丢弃。
 */
function mergeStrings(prev: readonly string[], next: readonly string[], max = 16): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...prev, ...next]) {
    const s = raw.trim();
    if (!s) continue;
    if (seen.has(s)) {
      const idx = ordered.indexOf(s);
      if (idx !== -1) ordered.splice(idx, 1);
    } else {
      seen.add(s);
    }
    ordered.push(s);
  }
  return ordered.length > max ? ordered.slice(-max) : ordered;
}

function tryJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function upsertSkill(
  map: Map<string, LoadedSkillEntry>,
  skillId: string,
  stylePack?: string,
  ref?: string,
): void {
  const cleanId = skillId.trim();
  if (!cleanId) return;
  const cur = map.get(cleanId) ?? { skillId: cleanId, references: [] };
  if (stylePack?.trim()) cur.stylePack = stylePack.trim();
  if (ref?.trim() && !cur.references.includes(ref.trim())) {
    cur.references.push(ref.trim());
  }
  map.set(cleanId, cur);
}

/** 阶段 1：零模型确定性抽取已加载技能、沙箱产物 ID、待决提案 ID 与最新检查点。 */
export function extractDeterministicFacts(
  messages: readonly AgentMessage[],
  prev?: StructuredCompactionState,
  decisions?: Readonly<Record<string, string>>,
): DeterministicFacts {
  let cognitivePhase: CognitivePhaseId | undefined = prev?.cognitivePhase;
  const skills = new Map<string, LoadedSkillEntry>();
  for (const item of prev?.loadedSkills ?? []) {
    skills.set(item.skillId, {
      skillId: item.skillId,
      ...(item.stylePack ? { stylePack: item.stylePack } : {}),
      references: [...item.references],
    });
  }
  const artifacts = new Map<string, CompactionArtifactEntry>();
  for (const item of prev?.stagedArtifacts ?? []) {
    artifacts.set(`${item.kind}:${item.id}`, { ...item });
  }
  const proposals = new Map<string, CompactionProposalEntry>();
  for (const item of prev?.pendingProposals ?? []) {
    proposals.set(item.id, { ...item });
  }
  let checkpoint: CompactionCheckpoint | undefined = prev?.checkpoint
    ? {
        goal: prev.checkpoint.goal,
        completed: [...prev.checkpoint.completed],
        nextSteps: [...prev.checkpoint.nextSteps],
        ...(prev.checkpoint.blockers ? { blockers: [...prev.checkpoint.blockers] } : {}),
      }
    : undefined;

  for (const msg of messages) {
    if (msg.role === "user") {
      const taggedPhase = parsePhaseTag(msg.text);
      if (taggedPhase && taggedPhase !== cognitivePhase) {
        skills.clear();
        cognitivePhase = taggedPhase;
      }
      for (const match of msg.text.matchAll(/<injected_skill\b[^>]*\bid="([^"]+)"/g)) {
        if (match[1]) upsertSkill(skills, match[1]);
      }
      continue;
    }
    if (msg.role !== "tool" || msg.isError) continue;
    const data = tryJson(msg.hostText ?? msg.text);
    if (!data) continue;

    if (msg.name === "skill_load") {
      const switchedPhase = strVal(data.switchedToPhase);
      if (switchedPhase && switchedPhase !== cognitivePhase) {
        skills.clear();
        cognitivePhase = switchedPhase;
      }
      if (data.blockedByPhase !== true) {
        upsertSkill(
          skills,
          strVal(data.skillId),
          strVal(data.appliedStyle),
          strVal(data.reference),
        );
      }
      continue;
    }

    if (msg.name === "session_checkpoint" && isRecord(data.checkpoint)) {
      const goal = strVal(data.checkpoint.goal);
      if (goal) {
        const blockers = strArr(data.checkpoint.blockers, 6);
        checkpoint = {
          goal,
          completed: strArr(data.checkpoint.completed, 12),
          nextSteps: strArr(data.checkpoint.nextSteps, 12),
          ...(blockers.length ? { blockers } : {}),
        };
      }
      continue;
    }

    if (strVal(data.candidateId)) {
      const id = strVal(data.candidateId);
      const chapterId = strVal(data.chapterId);
      const gate = isRecord(data.gate) ? data.gate : undefined;
      const status =
        gate && typeof gate.passed === "boolean"
          ? gate.passed
            ? "质检通过"
            : "质检待修"
          : undefined;
      artifacts.set(`candidate:${id}`, {
        kind: "candidate",
        id,
        ...(chapterId ? { chapterId } : {}),
        title: strVal(data.title) || id,
        ...(status ? { status } : {}),
      });
    } else if (
      strVal(data.proposalId) &&
      (Array.isArray(data.files) || data.staged === true || Boolean(strVal(data.summary)))
    ) {
      const id = strVal(data.proposalId);
      artifacts.set(`plan:${id}`, {
        kind: "plan",
        id,
        title: strVal(data.summary) || id,
      });
    } else if (
      (strVal(data.file) || strVal(data.draftFile)) &&
      (data.staged === true || (Boolean(strVal(data.title)) && isRecord(data.qa)))
    ) {
      const id = strVal(data.file) || strVal(data.draftFile);
      if (id) {
        const qa = isRecord(data.qa) ? data.qa : undefined;
        const status =
          qa && typeof qa.passed === "boolean" ? (qa.passed ? "质检通过" : "质检待修") : undefined;
        artifacts.set(`draft:${id}`, {
          kind: "draft",
          id,
          title: strVal(data.title) || id,
          ...(status ? { status } : {}),
        });
      }
    }

    if (isRecord(data.proposal)) {
      const id = strVal(data.proposal.id);
      const kind = strVal(data.proposal.kind);
      const title = strVal(data.proposal.title);
      if (id && kind) proposals.set(id, { id, kind, title: title || kind });
    }

    if (msg.name === "subagent_run" && isRecord(data.subagent)) {
      const subArtifacts = Array.isArray(data.subagent.artifacts) ? data.subagent.artifacts : [];
      for (const a of subArtifacts) {
        if (!isRecord(a)) continue;
        const kind = strVal(a.kind);
        const id = strVal(a.id);
        if (!kind || !id) continue;
        const chapterId = strVal(a.chapterId);
        artifacts.set(`${kind}:${id}`, {
          kind,
          id,
          ...(chapterId ? { chapterId } : {}),
          title: strVal(a.title) || id,
        });
      }
      const subProps = Array.isArray(data.subagent.proposals) ? data.subagent.proposals : [];
      for (const p of subProps) {
        if (!isRecord(p)) continue;
        const id = strVal(p.id);
        const kind = strVal(p.kind);
        if (id && kind) proposals.set(id, { id, kind, title: strVal(p.title) || kind });
      }
    }
  }

  return {
    ...(cognitivePhase ? { cognitivePhase } : {}),
    loadedSkills: [...skills.values()],
    stagedArtifacts: [...artifacts.values()].slice(-64),
    pendingProposals: [...proposals.values()]
      .filter((entry) => !decisions || !Object.hasOwn(decisions, entry.id))
      .slice(-64),
    ...(checkpoint ? { checkpoint } : {}),
  };
}

/** 阶段 2：把摘要模型的增量 JSON 与确定性事实 + 上一纪元状态无损合并（失败时安全降级）。 */
export function mergeCompactionState(
  rawModelOutput: string,
  facts: DeterministicFacts,
  prev?: StructuredCompactionState,
): { state: StructuredCompactionState; fallbackMarkdown?: string } {
  const epoch = (prev?.epoch ?? 0) + 1;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(rawModelOutput);
  const candidate = (fenced ? fenced[1] : rawModelOutput).trim();
  const parsed = tryJson(candidate);

  if (!parsed) {
    const state: StructuredCompactionState = {
      version: 1,
      epoch,
      activeTask: prev?.activeTask || facts.checkpoint?.goal || "持续创作协作",
      scopeSummary: prev?.scopeSummary || "",
      ...(facts.cognitivePhase ? { cognitivePhase: facts.cognitivePhase } : {}),
      loadedSkills: facts.loadedSkills,
      lockedDecisions: prev?.lockedDecisions ?? [],
      stagedArtifacts: facts.stagedArtifacts,
      pendingProposals: facts.pendingProposals,
      continuityFacts: prev?.continuityFacts ?? [],
      ...(facts.checkpoint ? { checkpoint: facts.checkpoint } : {}),
      openNextSteps: facts.checkpoint?.nextSteps ?? prev?.openNextSteps ?? [],
    };
    const cleanText = rawModelOutput.trim();
    return {
      state,
      ...(cleanText ? { fallbackMarkdown: cleanText } : {}),
    };
  }

  const activeTask =
    strVal(parsed.activeTask) || prev?.activeTask || facts.checkpoint?.goal || "持续创作协作";
  const scopeSummary = strVal(parsed.scopeSummary) || prev?.scopeSummary || "";
  const lockedDecisions = mergeStrings(
    prev?.lockedDecisions ?? [],
    strArr(parsed.lockedDecisions, 12),
    16,
  );
  const continuityFacts = mergeStrings(
    prev?.continuityFacts ?? [],
    strArr(parsed.continuityFacts, 12),
    16,
  );
  const openNextSteps = strArr(parsed.openNextSteps, 10);

  return {
    state: {
      version: 1,
      epoch,
      activeTask,
      scopeSummary,
      ...(facts.cognitivePhase ? { cognitivePhase: facts.cognitivePhase } : {}),
      loadedSkills: facts.loadedSkills,
      lockedDecisions,
      stagedArtifacts: facts.stagedArtifacts,
      pendingProposals: facts.pendingProposals,
      continuityFacts,
      ...(facts.checkpoint ? { checkpoint: facts.checkpoint } : {}),
      openNextSteps: openNextSteps.length > 0 ? openNextSteps : (facts.checkpoint?.nextSteps ?? []),
    },
  };
}

/** 渲染结构化压缩账单（供模型消费与前端展示）。 */
export function renderCompactionMarkdown(
  state: StructuredCompactionState,
  fallbackMarkdown?: string,
): string {
  const sections: string[] = [
    `【结构化创作压缩账单 · 第 ${state.epoch} 纪元】`,
    `- 当前任务：${state.activeTask}${state.scopeSummary ? `（${state.scopeSummary}）` : ""}`,
    ...(state.cognitivePhase ? [`- 当前认知阶段：${state.cognitivePhase}`] : []),
  ];
  if (state.loadedSkills.length > 0) {
    const list = state.loadedSkills
      .map((s) => {
        const extras = [
          s.stylePack ? `风格=${s.stylePack}` : "",
          s.references.length ? `参考=${s.references.join(",")}` : "",
        ].filter(Boolean);
        return extras.length ? `${s.skillId}(${extras.join("；")})` : s.skillId;
      })
      .join("、");
    sections.push(`- 已加载技能：${list}（以上规则已内化，仅在需核查细则时再调 skill_load）`);
  }
  if (state.lockedDecisions.length > 0) {
    sections.push(
      `### 1. 已锁定创作决策与约束\n${state.lockedDecisions.map((d) => `- ${d}`).join("\n")}`,
    );
  }
  if (state.continuityFacts.length > 0) {
    sections.push(
      `### 2. 连续性事实与现场锚点\n${state.continuityFacts.map((f) => `- ${f}`).join("\n")}`,
    );
  }
  if (state.stagedArtifacts.length > 0 || state.pendingProposals.length > 0) {
    const lines: string[] = [];
    for (const a of state.stagedArtifacts) {
      const scope = a.chapterId ? ` [${a.chapterId}]` : "";
      const st = a.status ? ` · ${a.status}` : "";
      lines.push(`- 沙箱产物(${a.kind})：${a.id}${scope}「${a.title}」${st}`);
    }
    for (const p of state.pendingProposals) {
      lines.push(`- 提案卡(${p.kind})：${p.id}「${p.title}」`);
    }
    sections.push(`### 3. 活跃暂存产物与提案 ID\n${lines.join("\n")}`);
  }
  if (state.checkpoint) {
    const cp = state.checkpoint;
    const lines = [
      `- 阶段目标：${cp.goal}`,
      ...(cp.completed.length ? [`- 已完成：${cp.completed.join("；")}`] : []),
      ...(cp.nextSteps.length ? [`- 下一步：${cp.nextSteps.join("；")}`] : []),
      ...(cp.blockers?.length ? [`- 风险/阻塞：${cp.blockers.join("；")}`] : []),
    ];
    sections.push(`### 4. 最近检查点\n${lines.join("\n")}`);
  }
  if (state.openNextSteps.length > 0) {
    sections.push(`### 5. 待办与下一步\n${state.openNextSteps.map((s) => `- ${s}`).join("\n")}`);
  }
  if (fallbackMarkdown) {
    sections.push(`### 补充摘要\n${fallbackMarkdown}`);
  }
  return sections.join("\n\n");
}

/** 渲染 <=400 字跨会话交接胶囊，供新建会话首轮零失忆无缝衔接。 */
export function renderHandoffCapsule(state: StructuredCompactionState): string {
  const parts: string[] = [
    `主目标：${state.activeTask}`,
    ...(state.cognitivePhase ? [`当前阶段：${state.cognitivePhase}`] : []),
  ];
  if (state.lockedDecisions.length > 0) {
    parts.push(`锁定决定：${state.lockedDecisions.slice(-4).join("；")}`);
  }
  if (state.stagedArtifacts.length > 0) {
    const latest = state.stagedArtifacts
      .slice(-3)
      .map((a) => `${a.kind}:${a.id}${a.chapterId ? `(${a.chapterId})` : ""}`)
      .join("、");
    parts.push(`活跃产物：${latest}`);
  }
  if (state.openNextSteps.length > 0) {
    parts.push(`下一步：${state.openNextSteps.slice(0, 3).join("；")}`);
  }
  const text = parts.join("\n");
  return text.length > 400 ? `${text.slice(0, 396)}…` : text;
}

/** 从磁盘 JSON 安全解析 StructuredCompactionState。 */
export function parseCompactionState(value: unknown): StructuredCompactionState | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const loadedSkills: LoadedSkillEntry[] = Array.isArray(value.loadedSkills)
    ? value.loadedSkills
        .filter(isRecord)
        .map((s) => ({
          skillId: strVal(s.skillId),
          ...(strVal(s.stylePack) ? { stylePack: strVal(s.stylePack) } : {}),
          references: strArr(s.references, 64),
        }))
        .filter((s) => Boolean(s.skillId))
    : [];
  const stagedArtifacts: CompactionArtifactEntry[] = Array.isArray(value.stagedArtifacts)
    ? value.stagedArtifacts
        .filter(isRecord)
        .map((a) => ({
          kind: strVal(a.kind),
          id: strVal(a.id),
          ...(strVal(a.chapterId) ? { chapterId: strVal(a.chapterId) } : {}),
          title: strVal(a.title),
          ...(strVal(a.status) ? { status: strVal(a.status) } : {}),
        }))
        .filter((a) => Boolean(a.kind && a.id))
    : [];
  const pendingProposals: CompactionProposalEntry[] = Array.isArray(value.pendingProposals)
    ? value.pendingProposals
        .filter(isRecord)
        .map((p) => ({
          id: strVal(p.id),
          kind: strVal(p.kind),
          title: strVal(p.title),
        }))
        .filter((p) => Boolean(p.id && p.kind))
    : [];
  let checkpoint: CompactionCheckpoint | undefined;
  if (isRecord(value.checkpoint) && strVal(value.checkpoint.goal)) {
    const blockers = strArr(value.checkpoint.blockers, 6);
    checkpoint = {
      goal: strVal(value.checkpoint.goal),
      completed: strArr(value.checkpoint.completed, 12),
      nextSteps: strArr(value.checkpoint.nextSteps, 12),
      ...(blockers.length ? { blockers } : {}),
    };
  }
  return {
    version: 1,
    epoch: typeof value.epoch === "number" && Number.isFinite(value.epoch) ? value.epoch : 1,
    activeTask: strVal(value.activeTask),
    scopeSummary: strVal(value.scopeSummary),
    ...(strVal(value.cognitivePhase) ? { cognitivePhase: strVal(value.cognitivePhase) } : {}),
    loadedSkills,
    lockedDecisions: strArr(value.lockedDecisions, 16),
    stagedArtifacts,
    pendingProposals,
    continuityFacts: strArr(value.continuityFacts, 16),
    ...(checkpoint ? { checkpoint } : {}),
    openNextSteps: strArr(value.openNextSteps, 10),
  };
}
