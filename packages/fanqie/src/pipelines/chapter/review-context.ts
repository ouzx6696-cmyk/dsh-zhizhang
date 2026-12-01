import path from "node:path";
import { readJson } from "@zhizhang/core/fs";
import type { ContextPacket } from "@zhizhang/core/pipeline";
import { lit, obj, opt, str } from "@zhizhang/core/schema";
import type { createBibleStore } from "../../bible/store.js";
import { listChapters, readChapter } from "../../commands/chapter.js";
import { readWorkPlan } from "../../commands/plan.js";
import { buildChapterContext, formatHandoffNatural } from "../../context/builder.js";
import { chapterPositionFromId } from "../../domain/chapter.js";
import { BOOK_PACES, inferPaceFromGenre, type BookPace } from "../../domain/pace.js";
import { resolveChapterPlan } from "../../domain/plan.js";

export { inferPaceFromGenre };

const DEFAULT_CONTINUITY_TOKENS = 6000;
const REVIEW_PREV_TAIL_CHARS = 800;

const CardPaceSchema = obj(
  {
    pace: opt(lit(...BOOK_PACES)),
    genre: opt(str()),
  },
  { strict: false },
);

export async function resolveWorkPace(workPath: string): Promise<BookPace> {
  const card = await readJson(path.join(workPath, "plan", "card.json"), CardPaceSchema).catch(
    () => undefined,
  );
  if (card?.pace) return card.pace;
  return inferPaceFromGenre(card?.genre);
}

export interface ContinuityPacketInput {
  workPath: string;
  chapterId: string;
  title: string;
  body: string;
  outline?: Record<string, string>;
  note?: string;
  extraSuffix?: ContextPacket["suffix"];
  contextTokens?: number;
  bibleStore: ReturnType<typeof createBibleStore>;
}

export async function buildContinuityContextPacket(
  input: ContinuityPacketInput,
): Promise<{ packet: ContextPacket; pace: BookPace; position: number }> {
  const [bible, chapters, plan, fallbackPace] = await Promise.all([
    input.bibleStore.read(input.workPath),
    listChapters(input.workPath).catch(() => []),
    readWorkPlan(input.workPath).catch((): Awaited<ReturnType<typeof readWorkPlan>> => ({
      volumes: [],
      outlines: [],
    })),
    resolveWorkPace(input.workPath),
  ]);

  const pace: BookPace = plan.card?.pace ?? fallbackPace;
  const listedSelf = chapters.find((c) => c.id === input.chapterId);
  const idPos = chapterPositionFromId(input.chapterId);
  const position =
    (listedSelf && listedSelf.position > 0 ? listedSelf.position : undefined) ??
    (idPos > 0 ? idPos : bible.chapters.length + 1);
  const view = input.bibleStore.asOf(bible, position);
  const prevRecord = bible.chapters
    .filter((c) => c.position < position)
    .sort((a, b) => b.position - a.position)[0];

  const previous = [...chapters]
    .filter((chapter) => chapter.position < position)
    .sort((a, b) => b.position - a.position)[0];
  let previousBody: string | undefined;
  if (previous) {
    const prevDoc = await readChapter(input.workPath, previous.id).catch(() => undefined);
    previousBody = prevDoc?.body;
  }

  const resolvedPlan = resolveChapterPlan({
    position,
    volumes: plan.volumes,
    outlines: plan.outlines,
    chapterOverride: input.outline,
    fallbackText: `章节 ${input.chapterId}「${input.title}」`,
  });
  const outlineText = resolvedPlan.outlineText || `章节 ${input.chapterId}「${input.title}」`;

  const directHits = input.bibleStore.match(view, [
    outlineText,
    prevRecord?.summary ?? "",
    input.body.slice(0, 1500),
    input.body.slice(-1000),
  ]);
  const hits = input.bibleStore.expandRelated(view, directHits, 3);

  const packet = buildChapterContext({
    chapterId: input.chapterId,
    position,
    outlineText,
    outlineSource: resolvedPlan.outlineSource,
    authorNote: input.note,
    previousSummary: prevRecord?.summary,
    previousHandoff: prevRecord
      ? formatHandoffNatural(prevRecord.handoff, prevRecord.hook, prevRecord.emotion)
      : undefined,
    previousBody,
    bookPlan: {
      title: plan.card?.title,
      genre: plan.card?.genre,
      pace,
      coreConflict: plan.foundation?.coreConflict,
      currentVolume: resolvedPlan.volume
        ? {
            volume: resolvedPlan.volume.volume,
            title: resolvedPlan.volume.title,
            summary: resolvedPlan.volume.summary ?? "",
          }
        : undefined,
      currentAct: resolvedPlan.act
        ? {
            id: resolvedPlan.act.id,
            title: resolvedPlan.act.title,
            summary: resolvedPlan.act.goal,
            startChapter: resolvedPlan.act.startChapter,
            endChapter: resolvedPlan.act.endChapter,
          }
        : undefined,
    },
    bible,
    view,
    hits,
    recentSummaries: bible.chapters
      .filter((c) => c.position < position)
      .sort((a, b) => a.position - b.position)
      .slice(-5)
      .map((c) => ({ position: c.position, summary: c.summary })),
    budget: input.contextTokens ?? DEFAULT_CONTINUITY_TOKENS,
    previousTextMode: { kind: "tail", chars: REVIEW_PREV_TAIL_CHARS },
  });

  if (input.extraSuffix && input.extraSuffix.length > 0) {
    for (const block of input.extraSuffix) {
      packet.suffix.push(block);
      packet.estimate += block.tokens;
    }
  }

  return { packet, pace, position };
}
