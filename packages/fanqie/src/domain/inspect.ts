import type { BookPace } from "./pace.js";

export interface ChapterInspectMetrics {
  hanCount: number;
  dialogueHanCount: number;
  dialogueRatio: number;
  exclamationCount: number;
  exclamationPer1k: number;
  paragraphCount: number;
}

export interface ChapterInspectIssue {
  code: string;
  label: string;
  detail: string;
  sample?: string;
}

export interface ChapterInspectReport {
  passed: boolean;
  metrics: ChapterInspectMetrics;
  hardIssues: ChapterInspectIssue[];
  softHints: ChapterInspectIssue[];
}

const DIALOGUE_SEGMENT_RE = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g;
const HAN_RE = /[\u4e00-\u9fff]/g;
const EXCLAMATION_RE = /[！!]/g;

const BROKEN_PUNCT_RE =
  /[？?] ?。|[！!] ?。|——。|(?:^|[，。！？\n])(?:轰|砰|咔嚓|啪|咚|哗啦|哐当)。/m;

const OMNISCIENT_CUE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "两人并不知道", pattern: /两人并不知道/ },
  { label: "他们不知道的是", pattern: /他们不知道的是/ },
  { label: "要知道，", pattern: /要知道，/ },
  { label: "远方同步切场", pattern: /与此同时[，,]?\s*(?:千里之外|万里之外|另一边|远在)/ },
];

const PLACEHOLDER_RESIDUE_RE =
  /【(?:待补|待写|待续|施工|占位)[^】]{0,20}】|\[(?:待补|待写|待续|施工|占位)[^\]]{0,20}\]/;
const MARKDOWN_BOLD_RE = /\*\*[^*\n]{1,60}\*\*|__[^_\n]{1,60}__/;
const TODO_RESIDUE_RE = /\b(?:TODO|TBD|FIXME|XXX)\b/i;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function countHan(text: string): number {
  return (text.match(HAN_RE) ?? []).length;
}

function extractSample(text: string, index: number, radius = 14): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius + 10);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function stripQuotedDialogue(body: string): string {
  return body.replace(DIALOGUE_SEGMENT_RE, " ");
}

/**
 * 纯函数章节正文机械质检：计算汉字数/对话占比/感叹号密度，识别阻塞硬错误与仅作复核的软线索。
 */
export function inspectChapterText(
  body: string,
  opts: { pace?: BookPace } = {},
): ChapterInspectReport {
  const normalized = body.replace(/\r\n?/g, "\n");
  const trimmed = normalized.trim();
  const paragraphs = normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const hanCount = countHan(normalized);
  const dialogueSegments = normalized.match(DIALOGUE_SEGMENT_RE) ?? [];
  const dialogueHanCount = dialogueSegments.reduce((sum, seg) => sum + countHan(seg), 0);
  const dialogueRatio = hanCount > 0 ? round1((dialogueHanCount / hanCount) * 100) : 0;
  const exclamationCount = (normalized.match(EXCLAMATION_RE) ?? []).length;
  const exclamationPer1k = hanCount > 0 ? round1((exclamationCount / hanCount) * 1000) : 0;

  const metrics: ChapterInspectMetrics = {
    hanCount,
    dialogueHanCount,
    dialogueRatio,
    exclamationCount,
    exclamationPer1k,
    paragraphCount: paragraphs.length,
  };

  const hardIssues: ChapterInspectIssue[] = [];
  const softHints: ChapterInspectIssue[] = [];

  if (trimmed.length === 0) {
    hardIssues.push({ code: "empty", label: "空稿", detail: "章节正文为空" });
    return { passed: false, metrics, hardIssues, softHints };
  }

  const htmlIdx = normalized.indexOf("<!--");
  if (htmlIdx !== -1) {
    hardIssues.push({
      code: "residue_html_comment",
      label: "HTML注释残留",
      detail: "正文存在未清理的 <!-- 注释标记",
      sample: extractSample(normalized, htmlIdx),
    });
  }

  const fenceMatch = /^\s*(?:`{3,}|~{3,})/m.exec(normalized);
  if (fenceMatch) {
    hardIssues.push({
      code: "residue_code_fence",
      label: "代码块围栏残留",
      detail: "正文存在 Markdown 代码块围栏（``` 或 ~~~）",
      sample: extractSample(normalized, fenceMatch.index),
    });
  }

  const todoMatch = TODO_RESIDUE_RE.exec(normalized);
  if (todoMatch) {
    hardIssues.push({
      code: "residue_todo",
      label: `施工标记:${todoMatch[0]}`,
      detail: `正文存在未完成标记 ${todoMatch[0]}`,
      sample: extractSample(normalized, todoMatch.index),
    });
  }

  const placeholderMatch = PLACEHOLDER_RESIDUE_RE.exec(normalized);
  if (placeholderMatch) {
    hardIssues.push({
      code: "residue_placeholder",
      label: "施工占位符",
      detail: `正文存在未替换占位符（${placeholderMatch[0]}）`,
      sample: extractSample(normalized, placeholderMatch.index),
    });
  }

  const boldMatch = MARKDOWN_BOLD_RE.exec(normalized);
  if (boldMatch) {
    hardIssues.push({
      code: "markdown_bold",
      label: "裸露Markdown粗体",
      detail: `正文出现裸露粗体符号（${boldMatch[0]}），成文应以词句和动作自然突出`,
      sample: extractSample(normalized, boldMatch.index),
    });
  }

  const brokenPunctMatch = BROKEN_PUNCT_RE.exec(normalized);
  if (brokenPunctMatch) {
    softHints.push({
      code: "broken_punct",
      label: "残废标点线索",
      detail: "存在 ？。/！。/——。 或拟声词后直接句号，请核对语气衔接",
      sample: extractSample(normalized, brokenPunctMatch.index),
    });
  }

  const narration = stripQuotedDialogue(normalized);
  for (const cue of OMNISCIENT_CUE_PATTERNS) {
    const m = cue.pattern.exec(narration);
    if (m) {
      softHints.push({
        code: "omniscient_cue",
        label: "视角越界线索",
        detail: `叙述段出现全知预告或远方切场词（${cue.label}），请确认未脱离当前视角感官`,
        sample: extractSample(narration, m.index),
      });
    }
  }

  if (hanCount >= 500 && exclamationPer1k > 12) {
    softHints.push({
      code: "exclamation_overload",
      label: "感叹号密度偏高",
      detail: `每千字感叹号 ${exclamationPer1k} 个（> 12/千字），请复核是否过度靠叹号硬拔情绪`,
    });
  }

  if (hanCount >= 2000 && exclamationCount === 0) {
    softHints.push({
      code: "flat_long_chapter",
      label: "长章情绪偏平",
      detail: `当前 ${hanCount} 汉字但全章零感叹号，请确认关键交锋或情绪落点是否收束过平`,
    });
  }

  if (opts.pace === "fast" && hanCount >= 1200 && dialogueRatio < 18) {
    softHints.push({
      code: "low_dialogue_fast_pace",
      label: "快爽档对话占比较低",
      detail: `当前对话占比 ${dialogueRatio}%（< 18%），请检查中段是否叙述过密、缺少现场交锋反应`,
    });
  }

  return {
    passed: hardIssues.length === 0,
    metrics,
    hardIssues,
    softHints,
  };
}

/**
 * 将机械质检结果格式化为审读阶段参考线索，明确禁止机械全局替换。
 */
export function formatInspectHintsForReview(report: ChapterInspectReport): string {
  if (report.hardIssues.length === 0 && report.softHints.length === 0) return "";
  const lines: string[] = [
    `【机械质检线索】汉字 ${report.metrics.hanCount} · 对话占比 ${report.metrics.dialogueRatio}% · 感叹号 ${report.metrics.exclamationPer1k}/千字`,
  ];
  for (const issue of report.hardIssues) {
    lines.push(
      `- [硬问题] ${issue.label}：${issue.detail}${issue.sample ? `（片段：${issue.sample}）` : ""}`,
    );
  }
  for (const hint of report.softHints) {
    lines.push(
      `- [复核线索] ${hint.label}：${hint.detail}${hint.sample ? `（片段：${hint.sample}）` : ""}`,
    );
  }
  lines.push("说明：以上为机械扫描线索，请结合上下文逐条复核，严禁做全局正则盲替。");
  return lines.join("\n");
}
