/**
 * 结构化对话压缩账单与跨会话交接胶囊（纯函数层）：
 *  - 零模型确定性抽取：从历史工具消息精准回收 loadedSkills、沙箱产物 ID、未决提案 ID 与最新 checkpoint；
 *  - 增量合并：把模型输出的增量 JSON 与上一轮 compactionState + 确定性事实无损合并，彻底消除递归摘要漂移；
 *  - 规范渲染：产出可供模型与界面共同消费的结构化 Markdown 摘要与 <=400 字跨会话 Handoff 胶囊。
 */
import { isRecord } from "@zhizhang/core/schema";
import type { AgentMessage } from "./types.js";

export {
  parseCompactionState,
  renderCompactionMarkdown,
  renderHandoffCapsule,
} from "./compaction-format.js";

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
  loadedSkills: LoadedSkillEntry[];
  lockedDecisions: string[];
  stagedArtifacts: CompactionArtifactEntry[];
  pendingProposals: CompactionProposalEntry[];
  continuityFacts: string[];
  checkpoint?: CompactionCheckpoint;
  openNextSteps: string[];
}

export interface DeterministicFacts {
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

function mergeStrings(prev: readonly string[], next: readonly string[], max = 16): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...prev, ...next]) {
    const s = raw.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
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
): DeterministicFacts {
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
    if (msg.role !== "tool" || msg.isError) continue;
    const data = tryJson(msg.text);
    if (!data) continue;

    if (msg.name === "skill_load") {
      upsertSkill(skills, strVal(data.skillId), strVal(data.appliedStyle), strVal(data.reference));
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
    } else if (strVal(data.proposalId) && msg.name === "plan_stage") {
      const id = strVal(data.proposalId);
      artifacts.set(`plan:${id}`, {
        kind: "plan",
        id,
        title: strVal(data.summary) || id,
      });
    } else if (msg.name === "tt_draft_stage") {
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
    loadedSkills: [...skills.values()].slice(-12),
    stagedArtifacts: [...artifacts.values()].slice(-12),
    pendingProposals: [...proposals.values()].slice(-12),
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
