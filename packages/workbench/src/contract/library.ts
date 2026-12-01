import { arr, int, lit, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import type { LibrarySourceMeta, LibrarySourceSummary } from "@zhizhang/fanqie";
import { defineCommand, idField, pathField } from "./spec.js";
import type { TechniqueCardView } from "./views.js";

const techniqueCardInput: Parser<TechniqueCardView> = obj({
  id: str({ min: 1, max: 120 }),
  title: str({ min: 1, max: 200 }),
  category: str({ min: 1, max: 80 }),
  pattern: str({ min: 1, max: 4000 }),
  example: str({ max: 4000 }),
  usage: str({ max: 2000 }),
  layer: opt(lit("book", "arc", "unit", "chapter", "scene", "line")),
  dimension: opt(lit("structure", "character", "rhythm", "hook", "prose", "commercial")),
  readerWant: opt(str({ max: 1000 })),
  emotionArc: opt(str({ max: 1000 })),
  dramaticUnit: opt(str({ max: 1000 })),
  replaceables: opt(arr(str({ min: 1, max: 400 }), { max: 12 })),
  mustNotCopy: opt(arr(str({ min: 1, max: 400 }), { max: 12 })),
  transfer: opt(str({ max: 2000 })),
  failWhen: opt(str({ max: 2000 })),
  steps: opt(arr(str({ min: 1, max: 600 }), { max: 12 })),
  bannedDiction: opt(arr(str({ min: 1, max: 200 }), { max: 12 })),
  quoteStatus: opt(lit("verified", "partial", "unverified")),
  quoteLine: opt(int({ min: 1 })),
});

export const LIBRARY_COMMAND_SPECS = {
  "library.import": defineCommand<LibrarySourceMeta>()({
    input: obj({
      libraryRoot: pathField,
      id: str({ min: 1, max: 80 }),
      title: str({ min: 1, max: 200 }),
      content: str({ min: 1, max: 20_000_000 }),
    }),
    access: "write",
    refresh: "library",
  }),
  "library.list": defineCommand<{ sources: LibrarySourceSummary[] }>()({
    input: obj({ libraryRoot: pathField }),
    access: "read",
  }),
  "library.cards": defineCommand<{
    cards: TechniqueCardView[];
    report?: string;
    symptomIndex?: Record<string, readonly string[]>;
  }>()({
    input: obj({ libraryRoot: pathField, sourceId: idField }),
    access: "read",
  }),
  "library.cards.save": defineCommand<{ cards: TechniqueCardView[] }>()({
    input: obj({
      libraryRoot: pathField,
      sourceId: idField,
      cards: arr(techniqueCardInput, { max: 100 }),
    }),
    access: "write",
    refresh: "library",
  }),
  "library.dissect": defineCommand<{
    sourceId: string;
    title: string;
    cardCount: number;
    summary: string;
  }>()({
    input: obj({
      libraryRoot: pathField,
      sourceId: idField,
      title: str({ min: 1, max: 200 }),
      sourcePath: opt(pathField),
    }),
    access: "write",
    refresh: "library",
  }),
};
