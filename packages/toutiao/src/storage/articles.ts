import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  resolveResourcePathAsync,
  readJson,
  readTextIfExists,
  sha256,
} from "@zhizhang/core/fs";
import { commitIntent, type IntentWrite } from "@zhizhang/core/journal";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION, formatTag } from "@zhizhang/core/paths";
import { arr, bool, type Infer, lit, obj, opt, str } from "@zhizhang/core/schema";
import {
  assertArticleTransition,
  FIXED_DELIVERY_ENDING,
  type ArticleStatus,
} from "../domain/status.js";

export const ArticleMetaSchema = obj({
  format: formatTag,
  id: str({ min: 1 }),
  genre: str({ min: 1 }),
  driver: str({ min: 1 }),
  line: opt(str({ max: 120 })),
  tags: opt(arr(str({ min: 1, max: 40 }), { max: 20 })),
  pinned: opt(bool),
  archived: opt(bool),
  status: lit("初稿待改", "待验收", "已验收", "验收退回", "已交稿"),
  chosenTitle: opt(str()),
  acceptedRevision: opt(str()),
  deliveredRevision: opt(str()),
  rulesVersion: str({ min: 1 }),
  history: arr(obj({ to: str(), at: str() })),
});

export type ArticleMeta = Infer<typeof ArticleMetaSchema>;

export const SourceRecordSchema = obj(
  {
    id: str({ min: 1 }),
    kind: lit("paste", "file", "classic"),
    hash: opt(str()),
    at: opt(str()),
  },
  { strict: false },
);

export async function createArticle(
  articleDir: string,
  input: {
    id: string;
    genre: string;
    driver: string;
    title?: string;
    rulesVersion: string;
    nowIso: string;
  },
  lock: LockService,
): Promise<ArticleMeta> {
  return lock.write({ kind: "article", path: articleDir }, async () => {
    await fs.mkdir(path.join(articleDir, "sources"), { recursive: true });
    await fs.mkdir(path.join(articleDir, "drafts"), { recursive: true });
    const meta: ArticleMeta = {
      format: FORMAT_VERSION,
      id: input.id,
      genre: input.genre,
      driver: input.driver,
      line: undefined,
      tags: undefined,
      pinned: undefined,
      archived: undefined,
      status: "初稿待改",
      chosenTitle: input.title?.trim() || undefined,
      acceptedRevision: undefined,
      deliveredRevision: undefined,
      rulesVersion: input.rulesVersion,
      history: [{ to: "初稿待改", at: input.nowIso }],
    };
    await atomicWrite(path.join(articleDir, "meta.json"), JSON.stringify(meta, null, 2));
    return meta;
  });
}

export async function registerSource(
  articleDir: string,
  sourceId: string,
  kind: "paste" | "file" | "classic",
  content: string,
  nowIso: string,
  lock: LockService,
): Promise<void> {
  await lock.write({ kind: "article", path: articleDir }, async () => {
    const txtPath = await resolveResourcePathAsync(articleDir, "sources", `${sourceId}.txt`);
    const metaPath = await resolveResourcePathAsync(articleDir, "sources", `${sourceId}.json`);
    const prevTxt = await readTextIfExists(txtPath);
    const prevMeta = await readTextIfExists(metaPath);
    const nextMeta = JSON.stringify(
      { id: sourceId, kind, hash: sha256(content), at: nowIso },
      null,
      2,
    );
    await commitIntent(
      path.join(articleDir, ".journal"),
      {
        format: FORMAT_VERSION,
        id: `source-${sourceId}`,
        writes: [
          {
            path: txtPath,
            beforeHash: prevTxt === undefined ? null : sha256(prevTxt),
            after: content,
          },
          {
            path: metaPath,
            beforeHash: prevMeta === undefined ? null : sha256(prevMeta),
            after: nextMeta,
          },
        ],
        meta: { operation: "registerSource", sourceId },
      },
      lock,
      { kind: "article", path: articleDir },
    );
  });
}

export interface DraftFileEntry {
  file: string;
  path: string;
  mtimeMs: number;
}

export async function listDraftFiles(articleDir: string): Promise<DraftFileEntry[]> {
  const dir = path.join(articleDir, "drafts");
  const names = await fs.readdir(dir).catch(() => []);
  const entries: DraftFileEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".md") || name.startsWith(".") || /-alt-[\w-]+\.md$/i.test(name)) continue;
    const full = await resolveResourcePathAsync(articleDir, "drafts", name);
    const stat = await fs.stat(full).catch(() => undefined);
    if (!stat?.isFile()) continue;
    entries.push({ file: name, path: full, mtimeMs: stat.mtimeMs });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file));
  return entries;
}

export async function readLatestDraftFile(
  articleDir: string,
): Promise<{ file: string; path: string; text: string } | undefined> {
  const latest = (await listDraftFiles(articleDir))[0];
  if (!latest) return undefined;
  const text = (await readTextIfExists(latest.path)) ?? "";
  return { file: latest.file, path: latest.path, text };
}

export async function transitionArticleStatus(
  articleDir: string,
  to: ArticleStatus,
  nowIso: string,
  lock: LockService,
  options?: { acceptedRevision?: string | null },
): Promise<ArticleMeta> {
  return lock.write({ kind: "article", path: articleDir }, async () => {
    const metaFile = path.join(articleDir, "meta.json");
    const meta = await readJson(metaFile, ArticleMetaSchema);
    if (!meta) throw new AppError("input.not_found", `Article not found: ${articleDir}`);
    assertArticleTransition(meta.status, to);
    const nextAccepted =
      options?.acceptedRevision === null
        ? undefined
        : options?.acceptedRevision !== undefined
          ? options.acceptedRevision
          : to === "已验收"
            ? meta.acceptedRevision
            : undefined;
    const next: ArticleMeta = {
      ...meta,
      status: to,
      acceptedRevision: nextAccepted,
      history: [...meta.history, { to, at: nowIso }],
    };
    await atomicWrite(metaFile, JSON.stringify(next, null, 2));
    return next;
  });
}

export async function writeDeliverySheet(
  articleDir: string,
  title: string,
  body: string,
  nowIso: string,
  lock: LockService,
  deliveredRevision?: string,
  ledgerWrite?: IntentWrite,
): Promise<string> {
  return lock.write({ kind: "article", path: articleDir }, async () => {
    const metaFile = path.join(articleDir, "meta.json");
    const meta = await readJson(metaFile, ArticleMetaSchema);
    if (!meta) throw new AppError("input.not_found", `Article not found: ${articleDir}`);
    assertArticleTransition(meta.status, "已交稿");

    const outPath = path.join(articleDir, "交稿单.md");
    const trimmedBody = body.trim();
    const withEnding = trimmedBody.endsWith(FIXED_DELIVERY_ENDING)
      ? trimmedBody
      : `${trimmedBody}\n\n${FIXED_DELIVERY_ENDING}`;
    const content = `# ${title}\n\n${withEnding}\n`;
    const next: ArticleMeta = {
      ...meta,
      status: "已交稿",
      chosenTitle: title,
      ...(deliveredRevision ? { deliveredRevision } : {}),
      history: [...meta.history, { to: "已交稿", at: nowIso }],
    };
    const previous = await readTextIfExists(outPath);
    await commitIntent(
      path.join(articleDir, ".journal"),
      {
        format: FORMAT_VERSION,
        id: "delivery",
        writes: [
          {
            path: outPath,
            beforeHash: previous === undefined ? null : sha256(previous),
            after: content,
          },
          ...(ledgerWrite ? [ledgerWrite] : []),
          {
            path: metaFile,
            beforeHash: sha256((await readTextIfExists(metaFile)) ?? ""),
            after: JSON.stringify(next, null, 2),
          },
        ],
        meta: { operation: "delivery", acceptedRevision: meta.acceptedRevision ?? "" },
      },
      lock,
      { kind: "article", path: articleDir },
    );
    return outPath;
  });
}
