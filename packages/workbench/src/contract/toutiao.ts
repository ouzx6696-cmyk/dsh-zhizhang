import { bool, int, lit, obj, opt, str } from "@zhizhang/core/schema";
import type { LedgerMutateResult, LedgerShowResult } from "@zhizhang/toutiao/rules";
import type { ArticleRowView } from "@zhizhang/toutiao/view";
import { defineCommand, idField } from "./spec.js";

export const TOUTIAO_COMMAND_SPECS = {
  "toutiao.articles": defineCommand<{ rows: ArticleRowView[] }>()({
    input: obj({ root: idField }),
    access: "read",
  }),
  "toutiao.article.create": defineCommand<{ articleDir: string }>()({
    input: obj({ root: idField, genre: idField, driver: idField }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.article.transition": defineCommand<{ status: string }>()({
    input: obj({ articleDir: idField, to: idField }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.article.deliver": defineCommand<{ deliveryPath: string }>()({
    input: obj({
      articleDir: idField,
      title: str({ min: 1, max: 200 }),
      body: str({ min: 1, max: 400_000 }),
      expectedRevision: opt(str()),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.article.export": defineCommand<{ outPath: string; articleId: string; chars: number }>()({
    input: obj({
      articleDir: idField,
      outPath: idField,
      format: opt(lit("md", "txt")),
      includeDelivery: opt(bool),
    }),
    access: "read",
  }),
  "toutiao.draft.get": defineCommand<{
    /** 最新草稿；尚无草稿时 file 为空串。revision 与 toutiao.draft.save 的版本口径一致。 */
    file: string;
    title: string;
    body: string;
    revision: string;
  }>()({
    input: obj({ articleDir: idField }),
    access: "read",
  }),
  "toutiao.draft.save": defineCommand<{ draftPath: string; revision: string; chars: number }>()({
    input: obj({
      articleDir: idField,
      title: opt(str({ max: 200 })),
      body: str({ min: 1, max: 400_000 }),
      revision: opt(str()),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.source.register": defineCommand<{ sourceId: string }>()({
    input: obj({
      articleDir: idField,
      sourceId: idField,
      kind: lit("paste", "file", "classic"),
      content: str({ min: 1, max: 2_000_000 }),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.ledger.show": defineCommand<LedgerShowResult>()({
    input: obj({ ledgerPath: idField, last: opt(int({ min: 1, max: 200 })) }),
    access: "read",
  }),
  "toutiao.ledger.add": defineCommand<LedgerMutateResult>()({
    input: obj({
      cardPath: idField,
      ledgerPath: idField,
      articleId: opt(idField),
      status: opt(idField),
      date: opt(idField),
    }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.ledger.status": defineCommand<LedgerMutateResult>()({
    input: obj({ title: idField, to: idField, ledgerPath: idField, articleId: opt(idField) }),
    access: "write",
    refresh: "article",
  }),
  "toutiao.metrics.import": defineCommand<LedgerMutateResult>()({
    input: obj({
      articleId: idField,
      metricsJson: str({ min: 1, max: 400_000 }),
      ledgerPath: idField,
      url: opt(str()),
    }),
    access: "write",
    refresh: "article",
  }),
};
