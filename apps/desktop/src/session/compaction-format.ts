/** 结构化压缩账单的 Markdown 渲染、跨会话交接胶囊生成与磁盘安全解析。 */
import { isRecord } from "@zhizhang/core/schema";
import type {
  CompactionArtifactEntry,
  CompactionCheckpoint,
  CompactionProposalEntry,
  LoadedSkillEntry,
  StructuredCompactionState,
} from "./compaction-state.js";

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

/** 渲染结构化压缩账单（供模型消费与前端展示）。 */
export function renderCompactionMarkdown(
  state: StructuredCompactionState,
  fallbackMarkdown?: string,
): string {
  const sections: string[] = [
    `【结构化创作压缩账单 · 第 ${state.epoch} 纪元】`,
    `- 当前任务：${state.activeTask}${state.scopeSummary ? `（${state.scopeSummary}）` : ""}`,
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
  const parts: string[] = [`主目标：${state.activeTask}`];
  if (state.lockedDecisions.length > 0) {
    parts.push(`锁定决定：${state.lockedDecisions.slice(0, 4).join("；")}`);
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
    loadedSkills,
    lockedDecisions: strArr(value.lockedDecisions, 16),
    stagedArtifacts,
    pendingProposals,
    continuityFacts: strArr(value.continuityFacts, 16),
    ...(checkpoint ? { checkpoint } : {}),
    openNextSteps: strArr(value.openNextSteps, 10),
  };
}
