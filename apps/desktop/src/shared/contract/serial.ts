import { arr, int, lit, obj, opt, str } from "@zhizhang/core/schema";
import type { serial } from "@zhizhang/fanqie";
import { defineCommand, pathField } from "./spec.js";

export type SerialRunView = serial.SerialRun;
export type SerialPreviewView = Awaited<ReturnType<typeof serial.previewSerial>>;
export type SerialImpactView = Awaited<ReturnType<typeof serial.serialImpact>>;
export type SerialArchiveView = serial.SerialArchive;
export type SerialSettlementView = Awaited<ReturnType<typeof serial.prepareSettlement>>;
export type SerialSettlementConfirmView = Awaited<ReturnType<typeof serial.confirmSettlement>>;

const evidence = arr(
  obj({
    chapterId: str({ min: 1, max: 128 }),
    revision: str({ min: 1, max: 180 }),
    choiceQuote: str({ min: 2, max: 300 }),
    consequenceQuote: str({ min: 2, max: 300 }),
  }),
  { max: 100 },
);

const range = {
  work: pathField,
  startChapter: int({ min: 1 }),
  endChapter: int({ min: 1 }),
  versions: int({ min: 1, max: 20 }),
  runId: str({ min: 1, max: 100 }),
  mode: opt(lit("trial")),
  expectedRevision: opt(str({ min: 1, max: 180 })),
};

export const SERIAL_SPECS = {
  "fanqie.serial.list": defineCommand<SerialRunView[]>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
  "fanqie.serial.preview": defineCommand<SerialPreviewView>()({
    input: obj(range),
    access: "read",
  }),
  "fanqie.serial.run": defineCommand<SerialRunView>()({
    input: obj(range),
    access: "write",
    refresh: "rows",
    extraRefresh: ["chapter"],
  }),
  "fanqie.serial.cancel": defineCommand<{ cancelled: boolean }>()({
    input: obj({ work: pathField, runId: str({ min: 1, max: 100 }) }),
    access: "read",
  }),
  "fanqie.serial.impact": defineCommand<SerialImpactView>()({
    input: obj({ work: pathField, runId: str({ min: 1, max: 100 }) }),
    access: "read",
  }),
  "fanqie.serial.settlementPreview": defineCommand<SerialSettlementView>()({
    input: obj({
      work: pathField,
      scope: lit("act", "volume"),
      endChapter: int({ min: 1 }),
      promiseEvidence: opt(evidence),
    }),
    access: "read",
  }),
  "fanqie.serial.settlementConfirm": defineCommand<SerialSettlementConfirmView>()({
    input: obj({
      work: pathField,
      scope: lit("act", "volume"),
      endChapter: int({ min: 1 }),
      expectedRevision: str({ min: 1, max: 180 }),
      summary: opt(str({ min: 1, max: 10000 })),
      promiseEvidence: opt(evidence),
    }),
    access: "write",
    refresh: "rows",
    extraRefresh: ["chapter", "bible"],
  }),
  "fanqie.serial.archives": defineCommand<SerialArchiveView[]>()({
    input: obj({ work: pathField }),
    access: "read",
  }),
  "fanqie.serial.history": defineCommand<unknown>()({
    input: obj({ work: pathField, revision: str({ min: 1, max: 180 }) }),
    access: "read",
  }),
  "fanqie.serial.archivePreview": defineCommand<SerialSettlementView>()({
    input: obj({
      work: pathField,
      scope: lit("act", "volume"),
      endChapter: int({ min: 1 }),
    }),
    access: "read",
  }),
} as const;
