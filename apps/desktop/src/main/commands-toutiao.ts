import { commands as toutiao } from "@zhizhang/toutiao";
import { safeId, type CommandGroup, type CommandHandler } from "./commands-shared.js";

export const TOUTIAO_HANDLERS: { [K in CommandGroup<"toutiao">]: CommandHandler<K> } = {
  async "toutiao.articles"(input, ctx) {
    return toutiao.listArticleRowsCommand(ctx.inside(input.root));
  },
  async "toutiao.article.create"(input, ctx) {
    const { articleDir } = await toutiao.createArticleCommand(
      {
        root: ctx.inside(input.root),
        genre: input.genre,
        driver: input.driver,
        title: input.title,
      },
      ctx.locks,
    );
    return { articleDir };
  },
  async "toutiao.article.transition"(input, ctx) {
    const { status } = await toutiao.transitionArticleCommand(
      {
        articleDir: ctx.inside(input.articleDir),
        to: input.to,
        expectedRevision: input.expectedRevision,
      },
      ctx.locks,
    );
    return { status };
  },
  async "toutiao.article.deliver"(input, ctx) {
    const { deliveryPath } = await toutiao.deliverArticleCommand(
      {
        articleDir: ctx.inside(input.articleDir),
        title: input.title,
        body: input.body,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
      },
      ctx.locks,
    );
    return { deliveryPath };
  },
  async "toutiao.draft.choices"(input, ctx) {
    return toutiao.legacyChoices(ctx.inside(input.articleDir));
  },
  async "toutiao.draft.select"(input, ctx) {
    return toutiao.chooseLegacyDraft(
      ctx.inside(input.articleDir),
      input.file,
      input.digest,
      ctx.locks,
      ctx.clock,
    );
  },
  async "toutiao.draft.get"(input, ctx) {
    return toutiao.readDraftCommand(ctx.inside(input.articleDir));
  },
  async "toutiao.draft.save"(input, ctx) {
    return toutiao.saveDraftCommand(
      { ...input, articleDir: ctx.inside(input.articleDir) },
      ctx.locks,
    );
  },
  async "toutiao.source.register"(input, ctx) {
    return toutiao.registerSourceCommand(
      {
        articleDir: ctx.inside(input.articleDir),
        sourceId: safeId(input.sourceId, "sourceId"),
        kind: input.kind,
        content: input.content,
      },
      ctx.locks,
    );
  },
  async "toutiao.ledger.show"(input, ctx) {
    return toutiao.ledgerShowCommand(
      {
        ledgerPath: ctx.inside(input.ledgerPath),
        ...(input.last ? { last: input.last } : {}),
      },
      ctx.locks,
    );
  },
  async "toutiao.ledger.add"(input, ctx) {
    const ledgerPath = ctx.inside(input.ledgerPath);
    return ctx.locks.serial(ledgerPath, () =>
      toutiao.ledgerAddCommand(
        {
          ...input,
          cardPath: ctx.inside(input.cardPath),
          ledgerPath,
        },
        ctx.locks,
      ),
    );
  },
  async "toutiao.ledger.status"(input, ctx) {
    const ledgerPath = ctx.inside(input.ledgerPath);
    return ctx.locks.serial(ledgerPath, () =>
      toutiao.ledgerStatusCommand(
        {
          ...input,
          ledgerPath,
        },
        ctx.locks,
      ),
    );
  },
  async "toutiao.metrics.import"(input, ctx) {
    const ledgerPath = ctx.inside(input.ledgerPath);
    return ctx.locks.serial(ledgerPath, () =>
      toutiao.metricsImportCommand(
        {
          ...input,
          ledgerPath,
        },
        ctx.locks,
      ),
    );
  },
};
