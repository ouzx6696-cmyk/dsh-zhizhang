/**
 * 会话消息投影与 Token 估算：把落盘消息折叠为界面消息并绑定结果卡目标。
 */
import { estimateTokensRaw } from "@zhizhang/core/model";
import type {
  ActionProposal,
  ChatMessage,
  ProposalField,
  ProposalKind,
  ResultCard,
  ToolCallView,
} from "../shared/types.js";
import type { Target } from "../shared/views.js";
import type { AgentMessage, AssistantToolSpec } from "./types.js";

const PROPOSAL_KINDS = new Set<string>([
  "fanqie.bible",
  "fanqie.outline",
  "fanqie.chapter",
  "fanqie.work.settings",
  "toutiao.source",
]);

function isProposalKind(value: unknown): value is ProposalKind {
  return typeof value === "string" && PROPOSAL_KINDS.has(value);
}

function parseProposal(value: unknown): ActionProposal | null {
  if (typeof value !== "object" || value === null || !("proposal" in value)) return null;
  const raw: unknown = Reflect.get(value, "proposal");
  if (typeof raw !== "object" || raw === null) return null;
  const id = Reflect.get(raw, "id");
  const kind = Reflect.get(raw, "kind");
  const title = Reflect.get(raw, "title");
  const summary = Reflect.get(raw, "summary");
  const rawFields = Reflect.get(raw, "fields");
  const payload = Reflect.get(raw, "payload");
  if (
    typeof id !== "string" ||
    !id ||
    !isProposalKind(kind) ||
    typeof title !== "string" ||
    !title ||
    !Array.isArray(rawFields) ||
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }
  const fields: ProposalField[] = [];
  for (const item of rawFields) {
    if (typeof item !== "object" || item === null) continue;
    const label = Reflect.get(item, "label");
    const val = Reflect.get(item, "value");
    if (typeof label === "string" && typeof val === "string") {
      fields.push({ label, value: val });
    }
  }
  const payloadRecord: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) payloadRecord[k] = v;
  return {
    id,
    kind,
    title,
    ...(typeof summary === "string" && summary ? { summary } : {}),
    fields,
    payload: payloadRecord,
  };
}

function summarizeToolOutput(raw: string): string {
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  try {
    const parsed: unknown = JSON.parse(compact);
    if (typeof parsed === "object" && parsed !== null) {
      if ("title" in parsed && typeof parsed.title === "string") {
        const words =
          "body" in parsed && typeof parsed.body === "string" ? ` · ${parsed.body.length} 字` : "";
        return `${parsed.title}${words}`;
      }
      if ("chapters" in parsed && Array.isArray(parsed.chapters)) {
        return `共 ${parsed.chapters.length} 章`;
      }
      if ("findings" in parsed && Array.isArray(parsed.findings)) {
        return `巡检命中 ${parsed.findings.length} 条`;
      }
      if ("candidates" in parsed && Array.isArray(parsed.candidates)) {
        return `候选稿 ${parsed.candidates.length} 份`;
      }
      if ("entities" in parsed && Array.isArray(parsed.entities)) {
        return `实体 ${parsed.entities.length} 条`;
      }
      if ("runId" in parsed && typeof parsed.runId === "string") {
        return `runId: ${parsed.runId}`;
      }
      const proposal = parseProposal(parsed);
      if (proposal) {
        return proposal.title;
      }
    }
  } catch {
    // 非 JSON 文本直接截断展示
  }
  return compact.length > 140 ? `${compact.slice(0, 140)}…` : compact;
}

/** 把落盘消息折叠成界面消息：一轮里的工具调用并入该轮的助手回复。 */
export function toChatMessages(messages: AgentMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let texts: string[] = [];
  let thinkings: string[] = [];
  let tools: ToolCallView[] = [];
  let result: ResultCard | undefined;
  let proposals: ActionProposal[] = [];
  let turnId = "";
  let turnAt = 0;
  const flush = () => {
    if (
      texts.length === 0 &&
      tools.length === 0 &&
      thinkings.length === 0 &&
      proposals.length === 0
    ) {
      return;
    }
    out.push({
      id: turnId,
      role: "assistant",
      text: texts.join("\n\n"),
      at: turnAt,
      ...(thinkings.length ? { thinking: thinkings.join("\n\n") } : {}),
      ...(tools.length ? { tools } : {}),
      ...(result ? { result } : {}),
      ...(proposals.length ? { proposals } : {}),
    });
    texts = [];
    thinkings = [];
    tools = [];
    result = undefined;
    proposals = [];
  };
  for (const msg of messages) {
    if (msg.role === "user") {
      flush();
      out.push({ id: msg.id, role: "user", text: msg.text, at: msg.at });
    } else if (msg.role === "summary") {
      flush();
      out.push({ id: msg.id, role: "system", text: msg.text, at: msg.at });
    } else if (msg.role === "assistant") {
      turnId = msg.id;
      turnAt = msg.at;
      if (msg.text.trim()) texts.push(msg.text);
      if (msg.thinking?.trim()) thinkings.push(msg.thinking.trim());
      for (const call of msg.toolCalls) tools.push({ name: call.name, isError: false });
    } else {
      const hit = [...tools].reverse().find((t) => t.name === msg.name);
      if (hit) {
        hit.isError = msg.isError;
        const summary = summarizeToolOutput(msg.text);
        if (summary) hit.summary = summary;
      }
      if (!msg.isError) {
        try {
          const value: unknown = JSON.parse(msg.text);
          if (
            typeof value === "object" &&
            value !== null &&
            "runId" in value &&
            typeof value.runId === "string"
          ) {
            result = {
              kind: "run",
              target: { mode: "fanqie", path: "" },
              runId: value.runId,
              ...("kind" in value && typeof value.kind === "string"
                ? { pipeline: value.kind }
                : {}),
            };
          }
          const proposal = parseProposal(value);
          if (proposal) {
            proposals.push(proposal);
          }
        } catch {
          // 工具输出不是 JSON（自定义 render）时不生成结果卡
        }
      }
    }
  }
  flush();
  return out;
}

export function messageTokens(msg: AgentMessage): number {
  if (msg.role === "assistant") {
    return (
      estimateTokensRaw(msg.text) +
      (msg.toolCalls ? estimateTokensRaw(JSON.stringify(msg.toolCalls)) : 0)
    );
  }
  return estimateTokensRaw(msg.text);
}

export function contextTokens(
  system: string,
  messages: AgentMessage[],
  tools?: readonly AssistantToolSpec[],
): number {
  const toolOverhead = tools?.length ? estimateTokensRaw(JSON.stringify(tools)) : 0;
  return messages.reduce(
    (sum, msg) => sum + messageTokens(msg),
    estimateTokensRaw(system) + toolOverhead,
  );
}

/** 结果卡带上真实目标（落盘消息里只存 runId）。 */
export function decorateMessage(target: Target, message: ChatMessage): ChatMessage {
  return message.result ? { ...message, result: { ...message.result, target } } : message;
}
