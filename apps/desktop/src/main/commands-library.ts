import { commands as fanqie } from "@zhizhang/fanqie";
import { safeId, type CommandGroup, type CommandHandler } from "./commands-shared.js";

export const LIBRARY_HANDLERS: { [K in CommandGroup<"library">]: CommandHandler<K> } = {
  async "library.import"(input, ctx) {
    return fanqie.importLibrarySource(
      ctx.inside(input.libraryRoot),
      { id: safeId(input.id, "id"), title: input.title, content: input.content },
      ctx.locks,
    );
  },
  async "library.list"(input, ctx) {
    return { sources: await fanqie.listLibrarySources(ctx.inside(input.libraryRoot)) };
  },
  async "library.cards"(input, ctx) {
    const { cards, report, symptomIndex } = await fanqie.readLibraryCards(
      ctx.inside(input.libraryRoot),
      input.sourceId,
    );
    return {
      cards,
      ...(report !== undefined ? { report } : {}),
      ...(symptomIndex !== undefined ? { symptomIndex } : {}),
    };
  },
  async "library.cards.save"(input, ctx) {
    return fanqie.saveLibraryCards(
      ctx.inside(input.libraryRoot),
      safeId(input.sourceId, "sourceId"),
      input.cards,
      ctx.locks,
    );
  },
};
