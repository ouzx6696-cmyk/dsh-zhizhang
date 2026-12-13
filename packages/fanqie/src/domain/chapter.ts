import { AppError } from "@zhizhang/core/errors";
import {
  arr,
  bool,
  int,
  lit,
  obj,
  opt,
  parseJson,
  record,
  str,
  type Parser,
} from "@zhizhang/core/schema";
import { CHAPTER_STATUSES, type ChapterStatus } from "./status.js";

export interface ChapterFrontMatter {
  id: string;
  title: string;
  status: ChapterStatus;
  revision: string;
  outline?: Record<string, string>;
  scenes?: string[];
  review?: {
    round: number;
    verdict: "pass" | "revise" | "reject";
    quotes: string[];
    at: string;
  };
  editorPass?: boolean;
  editorRejections?: number;
  finalizedAt?: string;
}

export const ChapterFrontMatterSchema: Parser<ChapterFrontMatter> = obj(
  {
    id: str(),
    title: str(),
    status: lit(...CHAPTER_STATUSES),
    revision: str(),
    outline: opt(record(str())),
    scenes: opt(arr(str())),
    review: opt(
      obj(
        {
          round: int({ min: 0 }),
          verdict: lit("pass", "revise", "reject"),
          quotes: arr(str()),
          at: str(),
        },
        { strict: false },
      ),
    ),
    editorPass: opt(bool),
    editorRejections: opt(int({ min: 0 })),
    finalizedAt: opt(str()),
  },
  { strict: false },
);

export interface ChapterDocument {
  /** 只读派生状态，不写回用户文件。 */
  approvalChanged?: boolean;
  meta: ChapterFrontMatter;
  body: string;
}

export function parseChapterMarkdown(raw: string): ChapterDocument {
  const match = /^<!--\s*zhizhang:meta\s*\n([\s\S]*?)\n-->[ \t]*\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) {
    return {
      meta: { id: "", title: "", status: "drafting", revision: "rev-0" },
      body: raw,
    };
  }
  try {
    const meta = parseJson(match[1], ChapterFrontMatterSchema, "chapter.frontmatter");
    return { meta, body: match[2] };
  } catch (err) {
    throw new AppError("storage.format_unsupported", "章节前置元数据格式无效", {
      cause: err instanceof Error ? err.message : String(err),
    });
  }
}

export function serializeChapterMarkdown(doc: ChapterDocument): string {
  return `<!-- zhizhang:meta\n${JSON.stringify(doc.meta, null, 2)}\n-->\n${doc.body}`;
}

export function countChineseWords(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export function chapterPositionFromId(id: string): number {
  const m = /(\d+)/.exec(id);
  return m ? Number.parseInt(m[1], 10) : 0;
}
