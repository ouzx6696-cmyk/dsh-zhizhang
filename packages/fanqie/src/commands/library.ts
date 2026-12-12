import { systemClock } from "@zhizhang/core/clock";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isEnoent,
  resolveResourcePath,
  readJson,
  readTextIfExists,
} from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION, formatTag } from "@zhizhang/core/paths";
import { arr, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import {
  BUILTIN_TECHNIQUE_SOURCE_ID,
  BUILTIN_TECHNIQUE_SOURCE_TITLE,
  buildBuiltinTechniqueReport,
  buildSymptomIndexMap,
  isBuiltinLibrarySource,
  listBuiltinTechniqueCards,
} from "../domain/builtin-techniques.js";
import { auditTechniqueCards, TechniqueCardSchema, type TechniqueCard } from "../domain/dissect.js";

const ReferenceBindingItemSchema = obj({
  sourceId: str({ min: 1 }),
  cardIds: arr(str({ min: 1 })),
  scope: opt(lit("work", "chapter")),
  chapterId: opt(str({ min: 1 })),
  boundAt: str({ min: 1 }),
});

const ReferenceBindingsSchema = obj({
  format: formatTag,
  bindings: arr(ReferenceBindingItemSchema),
});

export type ReferenceBinding = Infer<typeof ReferenceBindingItemSchema>;

const LibrarySourceMetaSchema = obj({
  id: str({ min: 1 }),
  title: str({ min: 1 }),
  importedAt: str({ min: 1 }),
  chars: str({ min: 1 }),
});

const TechniqueCardListSchema = arr(TechniqueCardSchema);

export type LibrarySourceMeta = Infer<typeof LibrarySourceMetaSchema>;

export interface LibrarySourceSummary {
  id: string;
  title: string;
  importedAt: string;
  hasReport: boolean;
  cardCount: number;
  builtin?: boolean;
}

function builtinSourceSummary(): LibrarySourceSummary {
  return {
    id: BUILTIN_TECHNIQUE_SOURCE_ID,
    title: BUILTIN_TECHNIQUE_SOURCE_TITLE,
    importedAt: "2026-11-13T00:00:00.000Z",
    hasReport: true,
    cardCount: listBuiltinTechniqueCards().length,
    builtin: true,
  };
}

export async function importLibrarySource(
  libraryRoot: string,
  input: { id: string; title: string; content: string },
  lock: LockService = defaultLockService,
): Promise<LibrarySourceMeta> {
  if (isBuiltinLibrarySource(input.id)) {
    throw new AppError("gate.denied", "内置技法库为只读资源，不可覆写导入", {
      sourceId: input.id,
    });
  }
  return lock.write({ kind: "library", path: libraryRoot }, async () => {
    const sourcesDir = path.join(libraryRoot, "sources");
    await fs.mkdir(sourcesDir, { recursive: true });
    const meta: LibrarySourceMeta = {
      id: input.id,
      title: input.title,
      importedAt: systemClock.iso(),
      chars: String(input.content.length),
    };
    await atomicWrite(
      resolveResourcePath(libraryRoot, "sources", `${input.id}.txt`),
      input.content,
    );
    await atomicWrite(
      resolveResourcePath(libraryRoot, "sources", `${input.id}.meta.json`),
      JSON.stringify(meta, null, 2),
    );
    return meta;
  });
}

export async function listLibrarySources(libraryRoot: string): Promise<LibrarySourceSummary[]> {
  const builtin = builtinSourceSummary();
  if (!libraryRoot.trim()) return [builtin];
  const sourcesDir = path.join(libraryRoot, "sources");
  let files: string[];
  try {
    files = await fs.readdir(sourcesDir);
  } catch (err) {
    if (isEnoent(err)) return [builtin];
    throw new AppError("storage.io", `无法读取拆书库目录：${sourcesDir}`, { sourcesDir });
  }

  const out: LibrarySourceSummary[] = [];
  for (const file of files) {
    if (!file.endsWith(".meta.json")) continue;
    const meta = await readJson(path.join(sourcesDir, file), LibrarySourceMetaSchema).catch(
      () => undefined,
    );
    if (!meta || isBuiltinLibrarySource(meta.id)) continue;
    const analysisDir = resolveResourcePath(libraryRoot, "analyses", meta.id);
    const report = await readTextIfExists(path.join(analysisDir, "report.md"));
    const cards = await readJson(
      path.join(analysisDir, "cards.json"),
      TechniqueCardListSchema,
    ).catch(() => []);
    out.push({
      id: meta.id,
      title: meta.title,
      importedAt: meta.importedAt,
      hasReport: report !== undefined,
      cardCount: cards?.length ?? 0,
    });
  }
  return [builtin, ...out.sort((a, b) => a.importedAt.localeCompare(b.importedAt))];
}

export async function readLibraryCards(
  libraryRoot: string,
  sourceId: string,
): Promise<{
  cards: TechniqueCard[];
  report?: string;
  symptomIndex?: Record<string, readonly string[]>;
}> {
  if (isBuiltinLibrarySource(sourceId)) {
    return {
      cards: listBuiltinTechniqueCards(),
      report: buildBuiltinTechniqueReport(),
      symptomIndex: buildSymptomIndexMap(),
    };
  }
  const analysisDir = resolveResourcePath(libraryRoot, "analyses", sourceId);
  const cards =
    (await readJson(path.join(analysisDir, "cards.json"), TechniqueCardListSchema).catch(
      () => undefined,
    )) ?? [];
  const report = await readTextIfExists(path.join(analysisDir, "report.md"));
  return { cards, report };
}

/** 原子保存编辑后的技法卡，若对应原文存在则自动重做引文核验。 */
export async function saveLibraryCards(
  libraryRoot: string,
  sourceId: string,
  cards: unknown,
  lock: LockService = defaultLockService,
): Promise<{ cards: TechniqueCard[] }> {
  if (isBuiltinLibrarySource(sourceId)) {
    throw new AppError("gate.denied", "内置技法库为只读资源，不可直接修改", { sourceId });
  }
  const validated = TechniqueCardListSchema(cards, "cards");
  return lock.write({ kind: "library", path: libraryRoot }, async () => {
    const analysisDir = resolveResourcePath(libraryRoot, "analyses", sourceId);
    await fs.mkdir(analysisDir, { recursive: true });
    const sourceText = await readTextIfExists(
      resolveResourcePath(libraryRoot, "sources", `${sourceId}.txt`),
    );
    const nextCards = sourceText ? auditTechniqueCards(sourceText, validated).cards : validated;
    await atomicWrite(path.join(analysisDir, "cards.json"), JSON.stringify(nextCards, null, 2));
    return { cards: nextCards };
  });
}

export async function readWorkReferenceBindings(workPath: string): Promise<ReferenceBinding[]> {
  const file = path.join(workPath, "plan", "references.json");
  const existing = await readJson(file, ReferenceBindingsSchema).catch(() => undefined);
  return existing?.bindings ?? [];
}

export async function buildRemappedReferencesJson(
  workPath: string,
  idMap: ReadonlyMap<string, string>,
): Promise<string | undefined> {
  const file = path.join(workPath, "plan", "references.json");
  const existing = await readJson(file, ReferenceBindingsSchema).catch(() => undefined);
  if (!existing || existing.bindings.length === 0) return undefined;
  let changed = false;
  const deduped = new Map<string, ReferenceBinding>();
  for (const b of existing.bindings) {
    const nextChapterId = b.chapterId ? (idMap.get(b.chapterId) ?? b.chapterId) : undefined;
    if (nextChapterId !== b.chapterId) changed = true;
    const key = `${b.sourceId}\0${b.scope ?? "work"}\0${nextChapterId ?? ""}`;
    const prev = deduped.get(key);
    if (!prev) {
      deduped.set(key, nextChapterId ? { ...b, chapterId: nextChapterId } : { ...b });
    } else {
      changed = true;
      deduped.set(key, {
        ...prev,
        cardIds: Array.from(new Set([...prev.cardIds, ...b.cardIds])),
      });
    }
  }
  if (!changed) return undefined;
  return JSON.stringify({ format: FORMAT_VERSION, bindings: [...deduped.values()] }, null, 2);
}

export async function bindReferenceCards(
  workPath: string,
  libraryRoot: string,
  input: { sourceId: string; cardIds?: string[]; scope?: "work" | "chapter"; chapterId?: string },
  nowIso: string = systemClock.iso(),
  lock: LockService = defaultLockService,
): Promise<{ work: string; sourceId: string; boundCount: number }> {
  const { cards } = await readLibraryCards(libraryRoot, input.sourceId);
  const wanted = input.cardIds ?? cards.map((c) => c.id);
  const missing = wanted.filter((cardId) => !cards.some((c) => c.id === cardId));
  if (missing.length > 0 || wanted.length === 0) {
    throw new AppError("input.not_found", "拆书库里没有这些卡片", {
      sourceId: input.sourceId,
      missing,
    });
  }
  const scope = input.scope ?? (input.chapterId ? "chapter" : "work");
  const file = path.join(workPath, "plan", "references.json");
  await lock.write({ kind: "work", path: workPath }, async () => {
    const existing = await readJson(file, ReferenceBindingsSchema);
    const bindings = existing?.bindings ?? [];
    const matching = bindings.filter(
      (b) =>
        b.sourceId === input.sourceId &&
        (b.scope ?? "work") === scope &&
        (b.chapterId ?? "") === (input.chapterId ?? ""),
    );
    const combined = [...new Set([...matching.flatMap((b) => b.cardIds), ...wanted])];
    const next = [
      ...bindings.filter(
        (b) =>
          !(
            b.sourceId === input.sourceId &&
            (b.scope ?? "work") === scope &&
            (b.chapterId ?? "") === (input.chapterId ?? "")
          ),
      ),
      {
        sourceId: input.sourceId,
        cardIds: combined,
        scope,
        ...(input.chapterId ? { chapterId: input.chapterId } : {}),
        boundAt: nowIso,
      },
    ];
    await atomicWrite(file, JSON.stringify({ format: FORMAT_VERSION, bindings: next }, null, 2));
  });
  return { work: workPath, sourceId: input.sourceId, boundCount: wanted.length };
}
