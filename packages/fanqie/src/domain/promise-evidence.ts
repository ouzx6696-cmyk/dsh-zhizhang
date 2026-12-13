import { arr, obj, str, type Infer } from "@zhizhang/core/schema";

/** Optional excerpts supplied by a reader/reviewer, not model grades or novel records. */
export const PromiseEvidenceSchema = arr(
  obj({
    chapterId: str({ min: 1, max: 128 }),
    revision: str({ min: 1, max: 180 }),
    choiceQuote: str({ min: 2, max: 300 }),
    consequenceQuote: str({ min: 2, max: 300 }),
  }),
  { max: 100 },
);

export function locatePromiseEvidence(
  chapterId: string,
  revision: string,
  body: string,
  excerpts: Infer<typeof PromiseEvidenceSchema> = [],
) {
  const matches = excerpts.filter((e) => e.chapterId === chapterId);
  const supplied = matches[0];
  if (!supplied) return { state: "not_supplied" };
  if (matches.length !== 1) return { state: "ambiguous" };
  if (supplied.revision !== revision) return { state: "stale" };
  const choice = supplied.choiceQuote.trim(),
    consequence = supplied.consequenceQuote.trim();
  if (choice.length < 2 || consequence.length < 2 || choice === consequence)
    return { state: "indistinct" };
  const at = body.indexOf(choice);
  const then = body.indexOf(consequence, Math.max(0, at + choice.length));
  if (at < 0 || then < 0)
    return { state: "not_located", choiceFound: at >= 0, consequenceFound: then >= 0 };
  const cite = (quote: string, offset: number) => ({
    quote,
    offset,
    line: body.slice(0, offset).split("\n").length,
  });
  // Never call exact text presence a semantic pass; even two true quotes can be irrelevant.
  return { state: "located", choice: cite(choice, at), consequence: cite(consequence, then) };
}
