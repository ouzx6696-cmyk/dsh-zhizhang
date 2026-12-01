import { readLibraryCards, readWorkReferenceBindings } from "../../commands/library.js";
import type { ReferenceCardContext } from "../../context/format.js";
import { isBuiltinLibrarySource } from "../../domain/builtin-techniques.js";

/** 加载作品与章节绑定的技法参考卡；即使未传 libraryRoot，内置技法库仍可正常解析。 */
export async function loadChapterReferenceCards(
  workPath: string,
  chapterId: string,
  libraryRoot: string | undefined,
  briefBoundCardIds?: readonly string[],
): Promise<ReferenceCardContext[]> {
  const allBindings = await readWorkReferenceBindings(workPath);
  const activeBindings = allBindings
    .filter((b) => (b.scope ?? "work") === "work" || b.chapterId === chapterId)
    .filter((b) => Boolean(libraryRoot) || isBuiltinLibrarySource(b.sourceId))
    .sort((a, b) =>
      (a.scope ?? "work") === "chapter" ? -1 : (b.scope ?? "work") === "chapter" ? 1 : 0,
    );
  if (activeBindings.length === 0) return [];

  const loadedCards = (
    await Promise.all(
      activeBindings.map(async (binding) => {
        const { cards } = await readLibraryCards(libraryRoot ?? "", binding.sourceId);
        const scope = binding.scope ?? "work";
        return cards
          .filter((card) => binding.cardIds.includes(card.id))
          .map((card) => ({ ...card, scope }));
      }),
    )
  ).flat();

  const briefCardSet = briefBoundCardIds ? new Set(briefBoundCardIds) : null;
  const seenCard = new Set<string>();
  return loadedCards
    .filter((card) => {
      if (seenCard.has(card.id)) return false;
      if (briefCardSet && briefCardSet.size > 0 && !briefCardSet.has(card.id)) return false;
      seenCard.add(card.id);
      return true;
    })
    .map((card) => {
      const chapterScope: "work" | "chapter" = "chapter";
      return briefCardSet && briefCardSet.has(card.id) ? { ...card, scope: chapterScope } : card;
    });
}
