import { arr, bool, lit, obj, opt, str } from "@zhizhang/core/schema";
import type { exchange } from "@zhizhang/fanqie";
import { defineCommand, idField, pathField } from "./spec.js";

type Report = exchange.SkillExchangeReport;
const fingerprint = str({ min: 1, max: 128 });
const exportOptions = { work: pathField, includeDrafts: opt(bool), supplement: opt(bool) };
const upload = arr(obj({ path: pathField, data: str({ max: 22400000 }) }), { max: 10000 });
export const EXCHANGE_SPECS = {
  "fanqie.exchange.previewImport": defineCommand<(Report & { ticket: string }) | null>()({
    input: obj({
      root: pathField,
      chapterStatus: opt(lit("drafted", "final")),
      supplement: opt(bool),
      files: opt(upload),
      extra: opt(upload),
    }),
    access: "read",
  }),
  "fanqie.exchange.import": defineCommand<Report>()({
    input: obj({
      root: pathField,
      ticket: idField,
      fingerprint,
      name: str({ min: 1, max: 100, trim: true }),
    }),
    access: "write",
    refresh: "rows",
  }),
  "fanqie.exchange.previewExport": defineCommand<Report>()({
    input: obj(exportOptions),
    access: "read",
  }),
  "fanqie.exchange.export": defineCommand<(Report & { downloadUrl?: string }) | null>()({
    input: obj({ ...exportOptions, fingerprint }),
    access: "write",
  }),
};
