import { readWorkMeta } from "../storage/work.js";
import path from "node:path";
import { readJson } from "@zhizhang/core/fs";
import { lit, obj, opt, str } from "@zhizhang/core/schema";
import { BOOK_PACES, inferPaceFromGenre, type BookPace } from "../domain/pace.js";

export { inferPaceFromGenre };

const CardPaceSchema = obj(
  {
    pace: opt(lit(...BOOK_PACES)),
    genre: opt(str()),
  },
  { strict: false },
);

export async function resolveWorkPace(workPath: string): Promise<BookPace> {
  const meta = await readWorkMeta(workPath).catch(() => undefined);
  if (meta?.writing?.pace) return meta.writing.pace;
  const card = await readJson(path.join(workPath, "plan", "card.json"), CardPaceSchema).catch(
    () => undefined,
  );
  if (card?.pace) return card.pace;
  if (!card?.genre?.trim()) {
    const initial = await readJson(
      path.join(workPath, "plan", "opening.json"),
      CardPaceSchema,
    ).catch(() => undefined);
    if (initial?.pace) return initial.pace;
  }
  return inferPaceFromGenre(card?.genre);
}
