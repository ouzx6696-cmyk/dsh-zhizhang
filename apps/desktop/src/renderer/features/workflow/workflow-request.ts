export type StartKind =
  | "fanqie.book"
  | "fanqie.chapter"
  | "fanqie.review"
  | "fanqie.revise"
  | "fanqie.ledger"
  | "fanqie.health"
  | "toutiao.article";

export type ReviseMode = "revise" | "deai" | "polish";

export const REVISE_MODES: ReviseMode[] = ["revise", "deai", "polish"];

export const FANQIE_TOOL_KINDS: StartKind[] = [
  "fanqie.review",
  "fanqie.ledger",
  "fanqie.health",
  "fanqie.book",
];

const FANQIE_KINDS: StartKind[] = ["fanqie.chapter", "fanqie.revise", ...FANQIE_TOOL_KINDS];

export function isFanqieStartKind(value: string): value is StartKind {
  return FANQIE_KINDS.some((k) => k === value);
}

function linesOf(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface WorkflowRequestInput {
  kind: StartKind;
  targetName: string;
  workTitle: string;
  chapter: string;
  chaptersCount: number;
  note: string;
  reviseMode: ReviseMode;
  continueFromExisting: boolean;
  golden: boolean;
  multiAngle: boolean;
  previousCandidateId: string;
  briefGoal: string;
  briefBeats: string;
  briefKeep: string;
  briefAvoid: string;
  article: { genre: string; driver: string } | null;
}

export function buildBrief(input: {
  briefGoal: string;
  briefBeats: string;
  briefKeep: string;
  briefAvoid: string;
}) {
  const agreedBeats = linesOf(input.briefBeats);
  const mustKeepQuotes = linesOf(input.briefKeep);
  const avoidPatterns = linesOf(input.briefAvoid);
  const brief = {
    ...(input.briefGoal.trim() ? { goal: input.briefGoal.trim() } : {}),
    ...(agreedBeats.length ? { agreedBeats } : {}),
    ...(mustKeepQuotes.length ? { mustKeepQuotes } : {}),
    ...(avoidPatterns.length ? { avoidPatterns } : {}),
  };
  return Object.keys(brief).length ? brief : undefined;
}

export function buildWorkflowRequest(input: WorkflowRequestInput): unknown {
  const extra = input.note.trim() ? { note: input.note.trim() } : {};
  switch (input.kind) {
    case "toutiao.article":
      return {
        articleId: input.targetName,
        genre: input.article?.genre ?? "",
        driver: input.article?.driver ?? "",
        ...(input.multiAngle ? { draftCount: 2 } : {}),
        ...extra,
      };
    case "fanqie.book":
      return {
        title: (input.workTitle || input.targetName).trim(),
        premise: input.note.trim(),
      };
    case "fanqie.health":
      return { upToChapter: Math.max(1, input.chaptersCount) };
    case "fanqie.ledger":
      return { chapterId: input.chapter };
    case "fanqie.revise":
      return { chapterId: input.chapter, mode: input.reviseMode, ...extra };
    case "fanqie.chapter": {
      const brief = buildBrief(input);
      return {
        chapterId: input.chapter,
        ...(input.continueFromExisting ? { continueFromExisting: true } : {}),
        ...(input.golden ? { golden: "true" } : {}),
        ...(input.previousCandidateId ? { previousCandidateId: input.previousCandidateId } : {}),
        ...(brief ? { brief } : {}),
        ...extra,
      };
    }
    default:
      return { chapterId: input.chapter, ...extra };
  }
}

export function isWorkflowReady(params: {
  readonly: boolean;
  kind: StartKind;
  article: { genre: string; driver: string } | null;
  chaptersCount: number;
  note: string;
  chapter: string;
}): boolean {
  if (params.readonly) return false;
  if (params.kind === "toutiao.article") return params.article !== null;
  if (params.kind === "fanqie.health") return params.chaptersCount > 0;
  if (params.kind === "fanqie.book") return params.note.trim().length > 0;
  return params.chapter.trim() !== "";
}

export function cleanChapterTitle(title: string | undefined, id: string): string {
  const raw = title && title !== id ? title.trim() : "";
  const clean = raw.replace(/^第[\d一二三四五六七八九十百千万零两〇]+章[\s：:·\-—]+/, "").trim();
  return clean || raw;
}
