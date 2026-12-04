/**
 * 子代理结构化结果与提案/产物投影解析辅助函数（配合 projection.ts 使用，保证单文件体积清晰精简）。
 */
import type { SubagentKind } from "@zhizhang/core/tool";
import type {
  ActionProposal,
  ProposalField,
  ProposalKind,
  StagedArtifactView,
  SubagentBranchView,
  SubagentTraceView,
} from "../shared/types.js";

const PROPOSAL_KINDS = new Set<string>([
  "fanqie.bible",
  "fanqie.outline",
  "fanqie.chapter",
  "fanqie.work.settings",
  "fanqie.plan.promote",
  "fanqie.chapter.review",
  "fanqie.chapter.finalize",
  "fanqie.chapter.merge",
  "fanqie.library.bind",
  "fanqie.library.save",
  "toutiao.source",
  "toutiao.transition",
  "toutiao.deliver",
]);

const SUBAGENT_KIND_SET = new Set<string>([
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
]);

function isProposalKind(value: unknown): value is ProposalKind {
  return typeof value === "string" && PROPOSAL_KINDS.has(value);
}

function isSubagentKind(value: unknown): value is SubagentKind {
  return typeof value === "string" && SUBAGENT_KIND_SET.has(value);
}

export function parseRawProposal(raw: unknown): ActionProposal | null {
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

export function parseProposal(value: unknown): ActionProposal | null {
  if (typeof value !== "object" || value === null || !("proposal" in value)) return null;
  return parseRawProposal(Reflect.get(value, "proposal"));
}

export function parseStagedNotice(raw: unknown): StagedArtifactView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind = Reflect.get(raw, "kind");
  const id = Reflect.get(raw, "id");
  const title = Reflect.get(raw, "title");
  if (
    (kind !== "candidate" && kind !== "plan" && kind !== "draft" && kind !== "delivery") ||
    typeof id !== "string" ||
    !id ||
    typeof title !== "string" ||
    !title
  ) {
    return null;
  }
  const chapterId = Reflect.get(raw, "chapterId");
  const summary = Reflect.get(raw, "summary");
  return {
    kind,
    id,
    title,
    ...(typeof chapterId === "string" && chapterId ? { chapterId } : {}),
    ...(kind === "candidate" ? { candidateId: id } : {}),
    ...(typeof summary === "string" && summary ? { summary } : {}),
  };
}

export function parseArtifact(value: unknown): StagedArtifactView | null {
  if (typeof value !== "object" || value === null) return null;
  const candidateId = Reflect.get(value, "candidateId");
  const chapterId = Reflect.get(value, "chapterId");
  if (typeof candidateId === "string" && typeof chapterId === "string") {
    const rawTitle = Reflect.get(value, "title");
    const label = Reflect.get(value, "label");
    const display =
      typeof rawTitle === "string" && rawTitle
        ? rawTitle
        : typeof label === "string" && label
          ? label
          : "";
    const wordCount = Reflect.get(value, "wordCount");
    return {
      kind: "candidate",
      id: candidateId,
      title: display ? `候选稿 · ${display}` : `候选稿 ${candidateId}`,
      chapterId,
      candidateId,
      ...(typeof wordCount === "number" ? { summary: `${wordCount} 字` } : {}),
    };
  }
  const proposalId = Reflect.get(value, "proposalId");
  if (typeof proposalId === "string") {
    const kind = Reflect.get(value, "kind");
    return {
      kind: "plan",
      id: proposalId,
      title: typeof kind === "string" ? `规划草案（${kind}）` : `规划草案 ${proposalId}`,
    };
  }
  const staged = Reflect.get(value, "staged");
  if (staged === true && typeof Reflect.get(value, "file") === "string") {
    const file = String(Reflect.get(value, "file"));
    const isPlan = file.includes("card");
    const title = Reflect.get(value, "title");
    return {
      kind: isPlan ? "plan" : "draft",
      id: file,
      title: typeof title === "string" && title ? title : file,
    };
  }
  return null;
}

export interface ParsedSubagentBundle {
  trace: SubagentTraceView;
  artifacts: StagedArtifactView[];
  proposals: ActionProposal[];
}

export function parseSubagentResult(value: unknown, msgId: string): ParsedSubagentBundle | null {
  if (typeof value !== "object" || value === null || !("subagent" in value)) return null;
  const raw: unknown = Reflect.get(value, "subagent");
  if (typeof raw !== "object" || raw === null) return null;
  const kind = Reflect.get(raw, "kind");
  const summary = Reflect.get(raw, "summary");
  if (!isSubagentKind(kind) || typeof summary !== "string") return null;

  const rawBranches = Reflect.get(raw, "branches");
  const branches: SubagentBranchView[] = [];
  if (Array.isArray(rawBranches)) {
    for (const item of rawBranches) {
      if (typeof item !== "object" || item === null) continue;
      const label = Reflect.get(item, "label");
      const ok = Reflect.get(item, "ok");
      const status = Reflect.get(item, "status");
      const bSummary = Reflect.get(item, "summary");
      const resolvedStatus =
        status === "done" || status === "failed"
          ? status
          : ok === true
            ? "done"
            : ok === false
              ? "failed"
              : undefined;
      let candidateId =
        typeof Reflect.get(item, "candidateId") === "string"
          ? String(Reflect.get(item, "candidateId"))
          : undefined;
      let artifactId =
        typeof Reflect.get(item, "artifactId") === "string"
          ? String(Reflect.get(item, "artifactId"))
          : undefined;
      const itemArtifacts = Reflect.get(item, "artifacts");
      if (!candidateId && Array.isArray(itemArtifacts)) {
        for (const a of itemArtifacts) {
          const parsed = parseStagedNotice(a);
          if (parsed?.kind === "candidate") {
            candidateId = parsed.id;
            artifactId = parsed.id;
            break;
          }
        }
      }
      if (typeof label === "string" && resolvedStatus) {
        branches.push({
          label,
          status: resolvedStatus,
          ...(typeof bSummary === "string" ? { summary: bSummary } : {}),
          ...(candidateId ? { candidateId } : {}),
          ...(artifactId ? { artifactId } : {}),
        });
      }
    }
  }

  const artifacts: StagedArtifactView[] = [];
  const rawArtifacts = Reflect.get(raw, "artifacts");
  if (Array.isArray(rawArtifacts)) {
    for (const item of rawArtifacts) {
      const parsed = parseStagedNotice(item);
      if (parsed) artifacts.push(parsed);
    }
  }

  const proposals: ActionProposal[] = [];
  const rawProposals = Reflect.get(raw, "proposals");
  if (Array.isArray(rawProposals)) {
    for (const item of rawProposals) {
      const parsed = parseRawProposal(item);
      if (parsed) proposals.push(parsed);
    }
  }

  const hitRate = Reflect.get(raw, "cacheHitRate");
  const tokens = Reflect.get(raw, "tokens");
  return {
    trace: {
      id: msgId,
      kind,
      title: "",
      status: "done",
      summary: summary.length > 260 ? `${summary.slice(0, 260)}…` : summary,
      ...(branches.length ? { branches } : {}),
      ...(typeof hitRate === "number" ? { cacheHitRate: hitRate } : {}),
      ...(typeof tokens === "number" ? { tokens } : {}),
    },
    artifacts,
    proposals,
  };
}
