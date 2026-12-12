import React, { Suspense, lazy, useMemo } from "react";
import { ArrowRight, BookOpen, GitFork, ShieldCheck, Sparkles, Wrench } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import type { ChatMessage, ToolCallView } from "../../../shared/types";
import type { Target } from "../../../shared/views";
import { toolLabel } from "../../../context";
import { useChat } from "../../state/chatStore";
import { forkConversation, navigate } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { run } from "../../format";
import { ArtifactCard } from "./ArtifactCard";
import { ProposalBatchBar } from "./ProposalBatchBar";
import { ProposalCard } from "./ProposalCard";
import { SubagentTraceCard } from "./SubagentTraceCard";

interface ChapterLike {
  readonly id: string;
  readonly title: string;
}

const Markdown = lazy(() => import("@zhizhang/ui/markdown").then((m) => ({ default: m.Markdown })));

const MemoRich = React.memo(function MemoRich({
  text,
  onLink,
}: {
  text: string;
  onLink?: (href: string) => void;
}) {
  return (
    <Suspense fallback={<p className="zz-message__text">{text}</p>}>
      <Markdown text={text} onLink={onLink} />
    </Suspense>
  );
});

/**
 * 将流式 Markdown 拆分为已闭合段落（memo 冻结）与末尾活跃块，
 * 避免每帧整段重解析导致长输出 O(N²) 卡顿；围栏代码块未闭合时不中途切分。
 */
function splitStreamingBlocks(text: string): string[] {
  const blocks: string[] = [];
  const lines = text.split("\n");
  let buf: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (!fenceChar) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(trimmed);
      if (open) {
        const marker = open[1];
        const rest = trimmed.slice(open[0].length);
        // 排除单行行内反引号（如 ```code```），仅在无闭合反引号时进入围栏状态
        if (marker[0] !== "`" || !rest.includes("`")) {
          fenceChar = marker[0];
          fenceLen = marker.length;
        }
      }
    } else {
      const closeRe = fenceChar === "`" ? /^ {0,3}(`{3,})\s*$/ : /^ {0,3}(~{3,})\s*$/;
      const close = closeRe.exec(trimmed);
      if (close && close[1].length >= fenceLen) {
        fenceChar = "";
        fenceLen = 0;
      }
    }
    if (!fenceChar && line.trim() === "" && buf.length > 0) {
      blocks.push(buf.join("\n"));
      buf = [];
    } else {
      buf.push(line);
    }
  }
  if (buf.length > 0) blocks.push(buf.join("\n"));
  return blocks;
}

function StreamingRich({ text }: { text: string }) {
  const blocks = useMemo(() => splitStreamingBlocks(text), [text]);
  return (
    <>
      {blocks.map((block, index) => (
        <MemoRich key={index} text={block} onLink={openExternalLink} />
      ))}
    </>
  );
}

const openExternalLink = (href: string) => run(() => desktop.openExternal(href));

interface CitationMatch {
  chapter: ChapterLike;
  ordinal: number;
  excerpt: string;
}

function extractCitation(text: string, chapters: readonly ChapterLike[]): CitationMatch | null {
  if (!chapters.length || !text) return null;
  let chapterIndex = -1;
  const idMatch = /\b(ch-0*(\d+))\b/i.exec(text);
  if (idMatch) {
    const rawId = idMatch[1].toLowerCase();
    chapterIndex = chapters.findIndex((c) => c.id.toLowerCase() === rawId);
    if (chapterIndex < 0) {
      const targetNum = Number(idMatch[2]);
      chapterIndex = chapters.findIndex((c) => {
        const m = /(\d+)$/.exec(c.id);
        return m ? Number(m[1]) === targetNum : false;
      });
    }
  }
  if (chapterIndex < 0) {
    const cnMatch = /第\s*(\d+)\s*章/.exec(text);
    if (cnMatch) {
      const n = Number(cnMatch[1]);
      chapterIndex = chapters.findIndex((c) => {
        const m = /(\d+)$/.exec(c.id);
        return m ? Number(m[1]) === n : false;
      });
      if (chapterIndex < 0 && n >= 1 && n <= chapters.length) chapterIndex = n - 1;
    }
  }
  if (chapterIndex < 0) {
    chapterIndex = chapters.findIndex(
      (ch) => ch.title && ch.title.length >= 2 && text.includes(ch.title),
    );
  }
  if (chapterIndex < 0) return null;
  const quoteMatch = /[「“]([^」”]{10,120})[」”]/.exec(text);
  return {
    chapter: chapters[chapterIndex],
    ordinal: chapterIndex + 1,
    excerpt: quoteMatch ? quoteMatch[1] : "",
  };
}

function CitationCard({
  match,
  onContinuityAudit,
}: {
  match: CitationMatch;
  onContinuityAudit?: () => void;
}) {
  const refLabel =
    match.chapter.title && match.chapter.title !== match.chapter.id
      ? `${match.chapter.id} · ${match.chapter.title}`
      : match.chapter.id;
  return (
    <aside className="zz-cite-card" data-testid="agent-citation">
      <header className="zz-cite-card__head">
        <BookOpen size={12} aria-hidden="true" />
        <span>{refLabel}</span>
      </header>
      {match.excerpt ? (
        <blockquote className="zz-cite-card__quote">{match.excerpt}</blockquote>
      ) : null}
      <div className="zz-cite-card__actions">
        <button
          type="button"
          className="zz-cite-card__link"
          onClick={() => run(() => navigate({ kind: "writing", chapterId: match.chapter.id }))}
        >
          {C.rail.locateSource}
          <ArrowRight size={12} aria-hidden="true" />
        </button>
        {onContinuityAudit ? (
          <button type="button" className="zz-cite-card__link" onClick={onContinuityAudit}>
            <ShieldCheck size={12} aria-hidden="true" />
            {C.rail.runContinuityAudit}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

function ThinkingBlock({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <details className="zz-thinking" open={live} data-testid="agent-thinking" data-live={live}>
      <summary className="zz-thinking__summary">
        <Sparkles size={12} aria-hidden="true" />
        <span>{live ? C.agent.thinkingLive : C.agent.thinkingProcess}</span>
      </summary>
      <p className="zz-thinking__body">{text}</p>
    </details>
  );
}

function ToolEvidence({ tools }: { tools: readonly ToolCallView[] }) {
  return (
    <details className="zz-tool-evidence" data-testid="agent-tools">
      <summary className="zz-message__tools">
        <Wrench size={12} aria-hidden="true" />
        <span>{C.cowriter.toolEvidence(tools.length)}</span>
      </summary>
      <ul className="zz-tool-evidence__list">
        {tools.map((t, index) => (
          <li key={`${t.name}-${index}`} data-error={Boolean(t.isError)}>
            <strong>
              {toolLabel(t.name)}
              {t.isError ? C.agent.toolFailed : ""}
            </strong>
            {t.summary ? <span className="zz-muted">{t.summary}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

const MessageItem = React.memo(function MessageItem({
  target,
  message,
  chapters,
  canFork,
  onContinuityAudit,
}: {
  target: Target;
  message: ChatMessage;
  chapters: readonly ChapterLike[];
  canFork: boolean;
  onContinuityAudit?: () => void;
}) {
  const skills = message.skillsLoaded ?? [];
  const tools = message.tools ?? [];
  const subagents = message.subagents ?? [];
  const artifacts = message.artifacts ?? [];
  const proposals = message.proposals ?? [];
  const citation = useMemo(
    () =>
      message.role === "assistant" && message.text ? extractCitation(message.text, chapters) : null,
    [message.role, message.text, chapters],
  );

  const phaseBadge = message.cognitivePhase ? C.agent.phaseLabel(message.cognitivePhase) : "";

  return (
    <li className="zz-message" data-testid="agent-message" data-role={message.role}>
      {phaseBadge || skills.length > 0 ? (
        <div className="zz-skill-badges" aria-label={C.agent.skillsLoaded}>
          {phaseBadge ? (
            <span className="zz-phase-badge" data-phase={message.cognitivePhase}>
              {phaseBadge}
            </span>
          ) : null}
          {skills.map((skillId) => (
            <span key={skillId} className="zz-skill-badge" data-testid="agent-skill-badge">
              /{skillId}
            </span>
          ))}
        </div>
      ) : null}
      {message.thinking ? <ThinkingBlock text={message.thinking} /> : null}
      {tools.length ? <ToolEvidence tools={tools} /> : null}
      {subagents.map((trace) => (
        <SubagentTraceCard key={trace.id} trace={trace} />
      ))}
      {message.text ? (
        message.role === "assistant" || message.role === "system" ? (
          <MemoRich text={message.text} onLink={openExternalLink} />
        ) : (
          <p className="zz-message__text">{message.text}</p>
        )
      ) : null}
      {artifacts.map((artifact) => (
        <ArtifactCard key={artifact.id} artifact={artifact} />
      ))}
      {proposals.map((proposal) => (
        <ProposalCard key={proposal.id} target={target} proposal={proposal} />
      ))}
      {proposals.length > 1 ? <ProposalBatchBar target={target} proposals={proposals} /> : null}
      {citation ? <CitationCard match={citation} onContinuityAudit={onContinuityAudit} /> : null}
      {canFork && message.role === "assistant" && !message.id.startsWith("local-") ? (
        <div className="zz-message__foot">
          <button
            type="button"
            className="zz-message__fork"
            data-testid="agent-fork-btn"
            onClick={() => void run(() => forkConversation(message.id))}
          >
            <GitFork size={11} aria-hidden="true" />
            {C.agent.forkAction}
          </button>
        </div>
      ) : null}
    </li>
  );
});

/** 独立的流式气泡叶组件：直接订阅 chatStore 流式增量、实时技能/子代理/产物卡片。 */
function AgentStreamBubble() {
  const stream = useChat((c) => c.stream);
  const thinkingStream = useChat((c) => c.thinkingStream);
  const activeSubagents = useChat((c) => c.activeSubagents);
  const liveSkills = useChat((c) => c.liveSkills);
  const liveArtifacts = useChat((c) => c.liveArtifacts);
  const hasAny =
    Boolean(stream || thinkingStream) ||
    activeSubagents.length > 0 ||
    liveSkills.length > 0 ||
    liveArtifacts.length > 0;
  if (!hasAny) return null;
  return (
    <li className="zz-message" data-role="assistant" data-testid="agent-stream">
      {liveSkills.length > 0 ? (
        <div className="zz-skill-badges">
          {liveSkills.map((skillId) => (
            <span key={skillId} className="zz-skill-badge">
              /{skillId}
            </span>
          ))}
        </div>
      ) : null}
      {thinkingStream ? <ThinkingBlock text={thinkingStream} live /> : null}
      {activeSubagents.map((trace) => (
        <SubagentTraceCard key={trace.id} trace={trace} live />
      ))}
      {stream ? <StreamingRich text={stream} /> : null}
      {liveArtifacts.map((artifact) => (
        <ArtifactCard key={artifact.id} artifact={artifact} />
      ))}
    </li>
  );
}

export function AgentMessages({
  target,
  messages,
  busy,
  onContinuityAudit,
}: {
  target: Target;
  messages: ChatMessage[];
  busy: boolean;
  onContinuityAudit?: () => void;
}) {
  const chapters = useDesktop((s) => s.chapters);
  return (
    <ol className="zz-messages" data-testid="agent-messages" aria-label={C.agent.log}>
      {messages.map((message) => (
        <MessageItem
          key={message.id}
          target={target}
          message={message}
          chapters={chapters}
          canFork={!busy}
          onContinuityAudit={onContinuityAudit}
        />
      ))}
      <AgentStreamBubble />
    </ol>
  );
}
