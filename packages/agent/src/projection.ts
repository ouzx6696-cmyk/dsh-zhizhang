/**
 * 会话消息投影与 Token 估算：把树状活跃分支消息折叠为界面 ChatMessage 列表，
 * 单次 JSON.parse 投影已加载 Skill、原子工具摘要、专家子代理卡、检查点、暂存产物卡与 13 类结构化提案卡。
 */
import { estimateTokensRaw } from "@zhizhang/core/model";
import { isRecord } from "@zhizhang/core/schema";
import type { SubagentKind } from "@zhizhang/core/tool";
import type {
  ActionProposal,
  ChatMessage,
  ProposalField,
  ProposalKind,
  StagedArtifactView,
  SubagentBranchView,
  SubagentTraceView,
  ToolCallView,
} from "./contracts.js";
import type { AgentMessage, AssistantToolSpec } from "./types.js";
import { parsePhaseTag } from "./phase.js";
import { stripInjectedSkillTags } from "./prompt.js";

const PROPOSAL_KIND_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

const SUBAGENT_KIND_SET = new Set<string>([
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
]);

const isProposalKind = (v: unknown, allowedKinds?: ReadonlySet<string>): v is ProposalKind =>
  typeof v === "string" && (allowedKinds ? allowedKinds.has(v) : PROPOSAL_KIND_PATTERN.test(v));
const isSubagentKind = (v: unknown): v is SubagentKind =>
  typeof v === "string" && SUBAGENT_KIND_SET.has(v);

function parseRawProposal(raw: unknown, allowedKinds?: ReadonlySet<string>): ActionProposal | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    !raw.id ||
    !isProposalKind(raw.kind, allowedKinds) ||
    typeof raw.title !== "string" ||
    !raw.title ||
    !Array.isArray(raw.fields) ||
    !isRecord(raw.payload)
  ) {
    return null;
  }
  const fields: ProposalField[] = [];
  for (const item of raw.fields) {
    if (isRecord(item) && typeof item.label === "string" && typeof item.value === "string") {
      fields.push({ label: item.label, value: item.value });
    }
  }
  return {
    id: raw.id,
    kind: raw.kind,
    title: raw.title,
    ...(typeof raw.summary === "string" && raw.summary ? { summary: raw.summary } : {}),
    fields,
    payload: { ...raw.payload },
  };
}

function parseProposal(value: unknown, allowedKinds?: ReadonlySet<string>): ActionProposal | null {
  return isRecord(value) && "proposal" in value
    ? parseRawProposal(value.proposal, allowedKinds)
    : null;
}

function parseStagedNotice(raw: unknown): StagedArtifactView | null {
  if (!isRecord(raw)) return null;
  const { kind, id, title, chapterId, summary } = raw;
  if (
    (kind !== "candidate" && kind !== "plan" && kind !== "draft" && kind !== "delivery") ||
    typeof id !== "string" ||
    !id ||
    typeof title !== "string" ||
    !title
  ) {
    return null;
  }
  return {
    kind,
    id,
    title,
    ...(typeof chapterId === "string" && chapterId ? { chapterId } : {}),
    ...(kind === "candidate" ? { candidateId: id } : {}),
    ...(typeof summary === "string" && summary ? { summary } : {}),
  };
}

function parseArtifact(value: unknown): StagedArtifactView | null {
  if (!isRecord(value)) return null;
  if (typeof value.candidateId === "string" && typeof value.chapterId === "string") {
    const display =
      typeof value.title === "string" && value.title
        ? value.title
        : typeof value.label === "string" && value.label
          ? value.label
          : "";
    return {
      kind: "candidate",
      id: value.candidateId,
      title: display ? `候选稿 · ${display}` : `候选稿 ${value.candidateId}`,
      chapterId: value.chapterId,
      candidateId: value.candidateId,
      ...(typeof value.wordCount === "number" ? { summary: `${value.wordCount} 字` } : {}),
    };
  }
  if (typeof value.proposalId === "string") {
    return {
      kind: "plan",
      id: value.proposalId,
      title:
        typeof value.kind === "string"
          ? `规划草案（${value.kind}）`
          : `规划草案 ${value.proposalId}`,
    };
  }
  if (
    typeof value.file === "string" &&
    (value.staged === true || (typeof value.title === "string" && isRecord(value.qa)))
  ) {
    return {
      kind: value.file.includes("card") ? "plan" : "draft",
      id: value.file,
      title: typeof value.title === "string" && value.title ? value.title : value.file,
    };
  }
  return null;
}

function parseSubagentResult(
  value: unknown,
  msgId: string,
  allowedKinds?: ReadonlySet<string>,
): {
  trace: SubagentTraceView;
  artifacts: StagedArtifactView[];
  proposals: ActionProposal[];
} | null {
  if (!isRecord(value) || !isRecord(value.subagent)) return null;
  const raw = value.subagent;
  if (!isSubagentKind(raw.kind) || typeof raw.summary !== "string") return null;

  const branches: SubagentBranchView[] = [];
  if (Array.isArray(raw.branches)) {
    for (const item of raw.branches) {
      if (!isRecord(item) || typeof item.label !== "string") continue;
      const resolvedStatus =
        item.status === "done" || item.status === "failed"
          ? item.status
          : item.ok === true
            ? "done"
            : item.ok === false
              ? "failed"
              : undefined;
      if (!resolvedStatus) continue;
      let candidateId = typeof item.candidateId === "string" ? item.candidateId : undefined;
      let artifactId = typeof item.artifactId === "string" ? item.artifactId : undefined;
      if (!candidateId && Array.isArray(item.artifacts)) {
        for (const a of item.artifacts) {
          const parsed = parseStagedNotice(a);
          if (parsed?.kind === "candidate") {
            candidateId = parsed.id;
            artifactId = parsed.id;
            break;
          }
        }
      }
      branches.push({
        label: item.label,
        status: resolvedStatus,
        ...(typeof item.summary === "string" ? { summary: item.summary } : {}),
        ...(candidateId ? { candidateId } : {}),
        ...(artifactId ? { artifactId } : {}),
      });
    }
  }

  const artifacts: StagedArtifactView[] = [];
  if (Array.isArray(raw.artifacts)) {
    for (const item of raw.artifacts) {
      const parsed = parseStagedNotice(item);
      if (parsed) artifacts.push(parsed);
    }
  }

  const proposals: ActionProposal[] = [];
  if (Array.isArray(raw.proposals)) {
    for (const item of raw.proposals) {
      const parsed = parseRawProposal(item, allowedKinds);
      if (parsed) proposals.push(parsed);
    }
  }

  const traceStatus: SubagentTraceView["status"] =
    raw.status === "failed" || raw.status === "cancelled" || raw.status === "done"
      ? raw.status
      : branches.length > 0 && branches.every((b) => b.status === "failed")
        ? "failed"
        : "done";

  return {
    trace: {
      id: msgId,
      kind: raw.kind,
      title: typeof raw.title === "string" ? raw.title : "",
      status: traceStatus,
      summary: raw.summary.length > 260 ? `${raw.summary.slice(0, 260)}…` : raw.summary,
      ...(branches.length ? { branches } : {}),
      ...(typeof raw.cacheHitRate === "number" ? { cacheHitRate: raw.cacheHitRate } : {}),
      ...(typeof raw.tokens === "number" ? { tokens: raw.tokens } : {}),
    },
    artifacts,
    proposals,
  };
}

function summarizeToolOutput(raw: string, parsed?: unknown): string {
  if (isRecord(parsed)) {
    if (
      isRecord(parsed.checkpoint) &&
      typeof parsed.checkpoint.goal === "string" &&
      parsed.checkpoint.goal
    ) {
      const doneCount = Array.isArray(parsed.checkpoint.completed)
        ? parsed.checkpoint.completed.length
        : 0;
      const nextCount = Array.isArray(parsed.checkpoint.nextSteps)
        ? parsed.checkpoint.nextSteps.length
        : 0;
      return `检查点：${parsed.checkpoint.goal}（已完成 ${doneCount} 项 · 待办 ${nextCount} 项）`;
    }
    if (parsed.blockedByPhase === true) {
      const target =
        typeof parsed.requestedSkillId === "string" ? parsed.requestedSkillId : "跨阶段技能";
      return `阶段隔离拦截：${target}`;
    }
    if (typeof parsed.skillId === "string") {
      const ref = typeof parsed.reference === "string" ? ` / ${parsed.reference}` : "";
      return `Skill: ${parsed.skillId}${ref}`;
    }
    if (typeof parsed.title === "string") {
      const words = typeof parsed.body === "string" ? ` · ${parsed.body.length} 字` : "";
      return `${parsed.title}${words}`;
    }
    if (Array.isArray(parsed.chapters)) return `共 ${parsed.chapters.length} 章`;
    if (typeof parsed.passed === "boolean") {
      const score = typeof parsed.score === "number" ? ` · ${parsed.score} 分` : "";
      return `${parsed.passed ? "门禁通过" : "门禁未通过"}${score}`;
    }
    if (typeof parsed.candidateId === "string") return `已暂存候选稿 ${parsed.candidateId}`;
    const proposal = parseProposal(parsed);
    if (proposal) return proposal.title;
  }
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
}

/** 把落盘活跃分支消息折叠成界面消息：一轮里的工具/技能/子代理/暂存产物/提案并入该轮助手回复。 */
export function toChatMessages(
  messages: AgentMessage[],
  opts?: { proposalKinds?: readonly string[] },
): ChatMessage[] {
  const allowedProposalKinds = opts?.proposalKinds?.length
    ? new Set(opts.proposalKinds)
    : undefined;
  const out: ChatMessage[] = [];
  let texts: string[] = [];
  let thinkings: string[] = [];
  let skillsLoaded: string[] = [];
  let tools: Array<ToolCallView & { callId?: string }> = [];
  let subagents: SubagentTraceView[] = [];
  let artifacts: StagedArtifactView[] = [];
  let proposals: ActionProposal[] = [];
  let turnId = "";
  let turnParentId: string | undefined;
  let hasTurnStart = false;
  let turnAt = 0;
  let activePhase: string | undefined;

  const flush = () => {
    if (
      texts.length === 0 &&
      tools.length === 0 &&
      thinkings.length === 0 &&
      proposals.length === 0 &&
      subagents.length === 0 &&
      artifacts.length === 0
    ) {
      hasTurnStart = false;
      turnId = "";
      turnParentId = undefined;
      return;
    }
    const cleanTools: ToolCallView[] = tools.map(({ callId: _callId, ...rest }) => rest);
    out.push({
      id: turnId,
      ...(turnParentId ? { parentId: turnParentId } : {}),
      role: "assistant",
      text: texts.join("\n\n"),
      at: turnAt,
      ...(activePhase ? { cognitivePhase: activePhase } : {}),
      ...(thinkings.length ? { thinking: thinkings.join("\n\n") } : {}),
      ...(skillsLoaded.length ? { skillsLoaded: [...new Set(skillsLoaded)] } : {}),
      ...(cleanTools.length ? { tools: cleanTools } : {}),
      ...(subagents.length ? { subagents } : {}),
      ...(artifacts.length ? { artifacts } : {}),
      ...(proposals.length ? { proposals } : {}),
    });
    texts = [];
    thinkings = [];
    skillsLoaded = [];
    tools = [];
    subagents = [];
    artifacts = [];
    proposals = [];
    turnId = "";
    turnParentId = undefined;
    hasTurnStart = false;
  };

  for (const msg of messages) {
    if (msg.role === "user") {
      flush();
      const taggedPhase = parsePhaseTag(msg.text);
      if (taggedPhase) activePhase = taggedPhase;
      out.push({
        id: msg.id,
        ...(msg.parentId ? { parentId: msg.parentId } : {}),
        role: "user",
        text: stripInjectedSkillTags(msg.text),
        at: msg.at,
        ...(taggedPhase ? { cognitivePhase: taggedPhase } : {}),
      });
    } else if (msg.role === "summary") {
      flush();
      out.push({
        id: msg.id,
        ...(msg.parentId ? { parentId: msg.parentId } : {}),
        role: "system",
        text: stripInjectedSkillTags(msg.text),
        at: msg.at,
      });
      if (msg.pendingCards?.length) {
        turnId = msg.id + "-proposals";
        turnAt = msg.at;
        for (const raw of msg.pendingCards) {
          const card = parseRawProposal(raw, allowedProposalKinds);
          if (card) proposals.push(card);
        }
        flush();
      }
    } else if (msg.role === "assistant") {
      if (!hasTurnStart) {
        hasTurnStart = true;
        turnParentId = msg.parentId;
      }
      turnId = msg.id;
      turnAt = msg.at;
      if (msg.text.trim()) texts.push(msg.text);
      if (msg.thinking?.trim()) thinkings.push(msg.thinking.trim());
      for (const call of msg.toolCalls) {
        tools.push({ callId: call.id, name: call.name, isError: false });
      }
    } else {
      turnId = msg.id;
      let parsed: unknown;
      try {
        parsed = JSON.parse(msg.hostText ?? msg.text);
      } catch {
        parsed = undefined;
      }
      const hit =
        (msg.callId ? tools.find((t) => t.callId === msg.callId) : undefined) ??
        [...tools].reverse().find((t) => t.name === msg.name);
      if (hit) {
        hit.isError = msg.isError;
        const summary = summarizeToolOutput(msg.text, parsed);
        if (summary) hit.summary = summary;
      }
      if (!msg.isError && parsed !== undefined) {
        if (msg.name === "skill_load" && isRecord(parsed)) {
          if (typeof parsed.switchedToPhase === "string" && parsed.switchedToPhase) {
            activePhase = parsed.switchedToPhase;
          }
          if (
            parsed.blockedByPhase !== true &&
            typeof parsed.skillId === "string" &&
            parsed.skillId
          ) {
            skillsLoaded.push(parsed.skillId);
          }
        }
        const sub = parseSubagentResult(parsed, msg.id, allowedProposalKinds);
        if (sub) {
          subagents.push(sub.trace);
          artifacts.push(...sub.artifacts);
          proposals.push(...sub.proposals);
        }
        const artifact = parseArtifact(parsed);
        if (artifact) artifacts.push(artifact);
        const proposal = parseProposal(parsed, allowedProposalKinds);
        if (proposal) proposals.push(proposal);
      }
    }
  }
  flush();
  return out;
}

export function messageTokens(msg: AgentMessage, model?: string): number {
  if (msg.role === "assistant") {
    return (
      estimateTokensRaw(msg.text, model) +
      (msg.toolCalls ? estimateTokensRaw(JSON.stringify(msg.toolCalls), model) : 0)
    );
  }
  return estimateTokensRaw(msg.text, model);
}

export function contextTokens(
  system: string,
  messages: AgentMessage[],
  tools?: readonly AssistantToolSpec[],
  model?: string,
): number {
  const toolOverhead = tools?.length ? estimateTokensRaw(JSON.stringify(tools), model) : 0;
  return messages.reduce(
    (sum, msg) => sum + messageTokens(msg, model),
    estimateTokensRaw(system, model) + toolOverhead,
  );
}
