/**
 * 章节正文确定性机械扫描原语（浏览器安全、零 node:* 依赖）：
 * 检测空稿、HTML 注释/乱码残留、代码块围栏、TODO/占位符、裸 Markdown 粗体/斜体/反引号、
 * 未闭合中英文引号/书名号/方头括号、段末切句断腰、残废标点与全知越界线索。
 */
import { countHan, isSeparatorOrSceneBreak } from "./rules.js";

export interface ChapterInspectIssue {
  code: string;
  label: string;
  detail: string;
  sample?: string;
  line?: number;
}

const DIALOGUE_SEGMENT_RE = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/g;
const BROKEN_PUNCT_RE =
  /[？?] ?。|[！!] ?。|——。|(?:^|[，。！？\n])(?:轰|砰|咔嚓|啪|咚|哗啦|哐当)。/m;

const OMNISCIENT_CUE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "两人并不知道", pattern: /两人并不知道/ },
  { label: "他们不知道的是", pattern: /他们不知道的是/ },
  { label: "要知道，", pattern: /要知道，/ },
  { label: "远方同步切场", pattern: /与此同时[，,]?\s*(?:千里之外|万里之外|另一边|远在)/ },
];

const PLACEHOLDER_RESIDUE_RE =
  /【\s*(?:待补|待写|待续|待修改|施工|占位)[^】]{0,20}】|\[\s*(?:待补|待写|待续|施工|占位)[^\]]{0,20}\]/;
const MARKDOWN_BOLD_RE = /\*\*[^*\n]{1,60}\*\*|__[^_\n]{1,60}__/;
const TODO_RESIDUE_RE = /(?<![A-Za-z0-9_])(?:TODO|TBD|FIXME|XXX)(?![A-Za-z0-9_])/i;
const INLINE_MARKDOWN_LEAK_RE =
  /`[^`\n]+`|^\s*#{1,6}\s+\S|^\s*[-*+]\s+\S|(?<!\*)\*(?!\s|\*)[^*\n]{2,120}(?<!\s|\*)\*(?!\*)/;
const TRAILING_SINGLE_QUOTE_RE = /(?:‘[^’。！？!?…\n]{1,30}’|'[^'。！？!?…\n]{1,30}')$/;
const TERMINAL_PARA_CHARS = new Set([..."。！？!?…—~～·”」』\"’)）】》〉：:.*]'"]);
const DANGLING_END_CHARS = new Set([..."，,、；;（([“「『"]);

function extractSample(text: string, index: number, radius = 14): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius + 10);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function countChar(text: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ch) n += 1;
  }
  return n;
}

export function detectMechanicalIssues(
  normalized: string,
  lines: readonly string[],
): { hardIssues: ChapterInspectIssue[]; mechanicalHints: ChapterInspectIssue[] } {
  const hardIssues: ChapterInspectIssue[] = [];
  const mechanicalHints: ChapterInspectIssue[] = [];

  if (normalized.trim().length === 0) {
    hardIssues.push({ code: "empty", label: "空稿", detail: "章节正文为空", line: 1 });
    return { hardIssues, mechanicalHints };
  }

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const lineNo = idx + 1;
    const stripped = line.trim();
    if (!stripped || isSeparatorOrSceneBreak(stripped)) continue;

    if (
      line.includes("<!--") ||
      line.includes("\ufffd") ||
      /<\s*\/?\s*i(?:\s+class\s*=|\s*>)/i.test(line)
    ) {
      hardIssues.push({
        code: "residue_html_comment",
        label: "施工或乱码残留",
        detail: `第${lineNo}行存在未清理的 HTML 注释或乱码残留`,
        sample: stripped.slice(0, 40),
        line: lineNo,
      });
    }
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      hardIssues.push({
        code: "residue_code_fence",
        label: "代码块围栏残留",
        detail: `第${lineNo}行存在 Markdown 代码块围栏`,
        sample: stripped.slice(0, 40),
        line: lineNo,
      });
    }
    const todoM = TODO_RESIDUE_RE.exec(line);
    if (todoM) {
      hardIssues.push({
        code: "residue_todo",
        label: `施工标记:${todoM[0]}`,
        detail: `第${lineNo}行存在未完成标记 ${todoM[0]}`,
        sample: extractSample(line, todoM.index),
        line: lineNo,
      });
    }
    const phM = PLACEHOLDER_RESIDUE_RE.exec(line);
    if (phM) {
      hardIssues.push({
        code: "residue_placeholder",
        label: "施工占位符",
        detail: `第${lineNo}行存在未替换占位符（${phM[0]}）`,
        sample: extractSample(line, phM.index),
        line: lineNo,
      });
    }
    const boldM = MARKDOWN_BOLD_RE.exec(line);
    if (boldM) {
      hardIssues.push({
        code: "markdown_bold",
        label: "裸露Markdown粗体",
        detail: `第${lineNo}行出现裸露粗体符号（${boldM[0]}），成文应以词句和动作自然突出`,
        sample: extractSample(line, boldM.index),
        line: lineNo,
      });
    }
    if (INLINE_MARKDOWN_LEAK_RE.test(line)) {
      mechanicalHints.push({
        code: "markdown_leak",
        label: "Markdown 格式泄漏",
        detail: `第${lineNo}行疑似残留反引号、斜体星号、子标题或列表符`,
        sample: stripped.slice(0, 40),
        line: lineNo,
      });
    }

    let punctIssue: string | undefined;
    if (countChar(stripped, "“") !== countChar(stripped, "”")) {
      punctIssue = "双引号未闭合待复核";
    } else if (
      countChar(stripped, "「") !== countChar(stripped, "」") ||
      countChar(stripped, "『") !== countChar(stripped, "』")
    ) {
      punctIssue = "直角引号未闭合待复核";
    } else if (countChar(stripped, "【") !== countChar(stripped, "】")) {
      punctIssue = "方头括号未闭合待复核";
    } else if (countChar(stripped, "《") !== countChar(stripped, "》")) {
      punctIssue = "书名号未闭合待复核";
    } else if ((countChar(stripped, '"') & 1) === 1) {
      punctIssue = "直引号未闭合待复核";
    } else {
      const last = stripped[stripped.length - 1] ?? "";
      const c0 = stripped[0] ?? "";
      if (DANGLING_END_CHARS.has(last)) {
        punctIssue = "段末疑似切句断腰未收尾";
      } else if (
        (!TERMINAL_PARA_CHARS.has(last) || last === "'" || last === "’") &&
        stripped.length >= 12
      ) {
        if (/[，,、；;]/.test(stripped) && !"#-*>".includes(c0)) {
          const probe = stripped.replace(TRAILING_SINGLE_QUOTE_RE, "").trimEnd();
          const probeLast = probe[probe.length - 1] ?? "";
          if (probe && !TERMINAL_PARA_CHARS.has(probeLast) && countHan(stripped) >= 12) {
            punctIssue = "段末疑似切句断腰缺终止标点";
          }
        }
      }
    }
    if (punctIssue) {
      mechanicalHints.push({
        code: "punct",
        label: punctIssue,
        detail: `第${lineNo}行${punctIssue}`,
        sample: stripped.slice(-36),
        line: lineNo,
      });
    }
  }

  return { hardIssues, mechanicalHints };
}

export function detectLegacySoftHints(
  normalized: string,
  stats?: {
    hanCount: number;
    exclamationCount: number;
    exclamationPer1k: number;
    dialogueRatio: number;
    pace?: string;
  },
): ChapterInspectIssue[] {
  if (normalized.trim().length === 0) return [];
  const hints: ChapterInspectIssue[] = [];
  const brokenPunctMatch = BROKEN_PUNCT_RE.exec(normalized);
  if (brokenPunctMatch) {
    hints.push({
      code: "broken_punct",
      label: "残废标点线索",
      detail: "存在 ？。/！。/——。 或拟声词后直接句号，请核对语气衔接",
      sample: extractSample(normalized, brokenPunctMatch.index),
    });
  }
  const narration = normalized.replace(DIALOGUE_SEGMENT_RE, " ");
  for (const cue of OMNISCIENT_CUE_PATTERNS) {
    const m = cue.pattern.exec(narration);
    if (m) {
      hints.push({
        code: "omniscient_cue",
        label: "视角越界线索",
        detail: `叙述段出现全知预告或远方切场词（${cue.label}），请确认未脱离当前视角感官`,
        sample: extractSample(narration, m.index),
      });
    }
  }
  if (stats) {
    if (stats.hanCount >= 500 && stats.exclamationPer1k > 12) {
      hints.push({
        code: "exclamation_overload",
        label: "感叹号密度偏高",
        detail: `每千字感叹号 ${stats.exclamationPer1k} 个（> 12/千字），请复核是否过度靠叹号硬拔情绪`,
      });
    }
    if (stats.hanCount >= 2000 && stats.exclamationCount === 0) {
      hints.push({
        code: "flat_long_chapter",
        label: "长章情绪偏平",
        detail: `当前 ${stats.hanCount} 汉字但全章零感叹号，请确认关键交锋或情绪落点是否收束过平`,
      });
    }
    if (stats.pace === "fast" && stats.hanCount >= 1200 && stats.dialogueRatio < 18) {
      hints.push({
        code: "low_dialogue_fast_pace",
        label: "快爽档对话占比较低",
        detail: `当前对话占比 ${stats.dialogueRatio}%（< 18%），请检查中段是否叙述过密、缺少现场交锋反应`,
      });
    }
  }
  return hints;
}
