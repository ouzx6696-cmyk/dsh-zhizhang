import { int, lit, obj, opt, str } from "@zhizhang/core/schema";
import type { LedgerMutateResult, LedgerShowResult } from "@zhizhang/toutiao/rules";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import { defineCommand, idField, pathField } from "./spec.js";

export const TOUTIAO_COMMAND_SPECS = {
  "toutiao.articles": defineCommand<{ rows: ArticleRowView[] }>()({
    input: obj({ root: pathField }),
    access: "read",
  }),
  "toutiao.article.create": defineCommand<{ articleDir: string }>()({
    input: obj({ root: pathField, genre: idField, driver: idField, title: opt(str({ max: 200 })) }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.article.transition": defineCommand<{ status: string }>()({
    input: obj({ articleDir: pathField, to: idField, expectedRevision: opt(str()) }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.article.deliver": defineCommand<{ deliveryPath: string }>()({
    input: obj({
      articleDir: pathField,
      title: str({ min: 1, max: 200 }),
      body: str({ min: 1, max: 400_000 }),
      expectedRevision: opt(str()),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.draft.choices": defineCommand<
    Array<{ file: string; digest: string; preview: string }>
  >()({
    input: obj({ articleDir: pathField }),
    access: "read",
  }),
  "toutiao.draft.select": defineCommand<{ file: string }>()({
    input: obj({
      articleDir: pathField,
      file: str({ min: 1, max: 255 }),
      digest: str({ min: 64, max: 64 }),
    }),
    access: "write",
    refresh: "draft",
    extraRefresh: ["article"],
  }),
  "toutiao.draft.get": defineCommand<{
    /** 最新草稿；尚无草稿时 file 为空串。revision 与 toutiao.draft.save 的版本口径一致。 */
    file: string;
    title: string;
    body: string;
    revision: string;
  }>()({
    input: obj({ articleDir: pathField }),
    access: "read",
  }),
  "toutiao.draft.save": defineCommand<{ draftPath: string; revision: string; chars: number }>()({
    input: obj({
      articleDir: pathField,
      title: opt(str({ max: 200 })),
      body: str({ min: 1, max: 400_000 }),
      revision: opt(str()),
    }),
    access: "write",
    refresh: "draft",
  }),
  "toutiao.source.register": defineCommand<{ sourceId: string }>()({
    input: obj({
      articleDir: pathField,
      sourceId: idField,
      kind: lit("paste", "file", "classic"),
      content: str({ min: 1, max: 2_000_000 }),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.ledger.show": defineCommand<LedgerShowResult>()({
    input: obj({ ledgerPath: pathField, last: opt(int({ min: 1, max: 200 })) }),
    access: "read",
  }),
  "toutiao.ledger.add": defineCommand<LedgerMutateResult>()({
    input: obj({
      cardPath: pathField,
      ledgerPath: pathField,
      articleId: opt(idField),
      status: opt(idField),
      date: opt(idField),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.ledger.status": defineCommand<LedgerMutateResult>()({
    input: obj({
      title: str({ min: 1, max: 200 }),
      to: idField,
      ledgerPath: pathField,
      articleId: opt(idField),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.metrics.import": defineCommand<LedgerMutateResult>()({
    input: obj({
      articleId: idField,
      metricsJson: str({ min: 1, max: 400_000 }),
      ledgerPath: pathField,
      url: opt(str()),
    }),
    access: "write",
    refresh: "article",
  }),
};
