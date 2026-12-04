/**
 * 会话消息投影与 Token 估算：把树状活跃分支消息折叠为界面 ChatMessage 列表，
 * 自动投影已加载 Skill、原子工具摘要（按 callId 精确匹配）、专家子代理卡（含分支产物与提案透传）、
 * 检查点摘要、暂存产物卡与 13 类结构化提案卡。
 */
import { estimateTokensRaw } from "@zhizhang/core/model";
import type {
  ActionProposal,
  ChatMessage,
  StagedArtifactView,
  SubagentTraceView,
  ToolCallView,
} from "../shared/types.js";
import { parseArtifact, parseProposal, parseSubagentResult } from "./projection-subagent.js";
import type { AgentMessage, AssistantToolSpec } from "./types.js";

function summarizeToolOutput(raw: string): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  try {
    const parsed: unknown = JSON.parse(compact);
    if (typeof parsed === "object" && parsed !== null) {
      if (
        "checkpoint" in parsed &&
        typeof parsed.checkpoint === "object" &&
        parsed.checkpoint !== null
      ) {
        const goal = Reflect.get(parsed.checkpoint, "goal");
        const completed = Reflect.get(parsed.checkpoint, "completed");
        const nextSteps = Reflect.get(parsed.checkpoint, "nextSteps");
        const doneCount = Array.isArray(completed) ? completed.length : 0;
        const nextCount = Array.isArray(nextSteps) ? nextSteps.length : 0;
        if (typeof goal === "string" && goal) {
          return `检查点：${goal}（已完成 ${doneCount} 项 · 待办 ${nextCount} 项）`;
        }
      }
      if ("skillId" in parsed && typeof parsed.skillId === "string") {
        const ref =
          "reference" in parsed && typeof parsed.reference === "string"
            ? ` / ${parsed.reference}`
            : "";
        return `Skill: ${parsed.skillId}${ref}`;
      }
      if ("title" in parsed && typeof parsed.title === "string") {
        const words =
          "body" in parsed && typeof parsed.body === "string" ? ` · ${parsed.body.length} 字` : "";
        return `${parsed.title}${words}`;
      }
      if ("chapters" in parsed && Array.isArray(parsed.chapters)) {
        return `共 ${parsed.chapters.length} 章`;
      }
      if ("passed" in parsed && typeof parsed.passed === "boolean") {
        const score =
          "score" in parsed && typeof parsed.score === "number" ? ` · ${parsed.score} 分` : "";
        return `${parsed.passed ? "门禁通过" : "门禁未通过"}${score}`;
      }
      if ("candidateId" in parsed && typeof parsed.candidateId === "string") {
        return `已暂存候选稿 ${parsed.candidateId}`;
      }
      const proposal = parseProposal(parsed);
      if (proposal) return proposal.title;
    }
  } catch {
    // 非 JSON 文本直接截断展示
  }
  return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
}

/** 把落盘活跃分支消息折叠成界面消息：一轮里的工具/技能/子代理/暂存产物/提案并入该轮助手回复。 */
export function toChatMessages(messages: AgentMessage[]): ChatMessage[] {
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
      out.push({
        id: msg.id,
        ...(msg.parentId ? { parentId: msg.parentId } : {}),
        role: "user",
        text: msg.text,
        at: msg.at,
      });
    } else if (msg.role === "summary") {
      flush();
      out.push({
        id: msg.id,
        ...(msg.parentId ? { parentId: msg.parentId } : {}),
        role: "system",
        text: msg.text,
        at: msg.at,
      });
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
      const hit =
        (msg.callId ? tools.find((t) => t.callId === msg.callId) : undefined) ??
        [...tools].reverse().find((t) => t.name === msg.name);
      if (hit) {
        hit.isError = msg.isError;
        const summary = summarizeToolOutput(msg.text);
        if (summary) hit.summary = summary;
      }
      if (!msg.isError) {
        try {
          const value: unknown = JSON.parse(msg.text);
          if (msg.name === "skill_load" && typeof value === "object" && value !== null) {
            const skillId = Reflect.get(value, "skillId");
            if (typeof skillId === "string" && skillId) skillsLoaded.push(skillId);
          }
          const sub = parseSubagentResult(value, msg.id);
          if (sub) {
            subagents.push(sub.trace);
            artifacts.push(...sub.artifacts);
            proposals.push(...sub.proposals);
          }
          const artifact = parseArtifact(value);
          if (artifact) artifacts.push(artifact);
          const proposal = parseProposal(value);
          if (proposal) proposals.push(proposal);
        } catch {
          // 非 JSON 文本忽略结构化卡片提取
        }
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
