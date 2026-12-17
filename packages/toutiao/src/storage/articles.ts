import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError, classify, isAppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  contentRevision,
  createResource,
  isEnoent,
  resolveResourcePathAsync,
  readJson,
  readTextIfExists,
  sha256,
} from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import type { LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION, formatTag } from "@zhizhang/core/paths";
import { arr, bool, type Infer, lit, obj, opt, str } from "@zhizhang/core/schema";
import {
  ARTICLE_STATUSES,
  assertArticleTransition,
  FIXED_DELIVERY_ENDING,
  isArticleLockedStatus,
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
  status: lit(...ARTICLE_STATUSES),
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
  return createResource(
    lock,
    { kind: "article", path: articleDir },
    "meta.json",
    new AppError("storage.conflict", `文章已存在：${input.id}`, { id: input.id }),
    async () => {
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
    },
  );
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

async function inventory(articleDir: string): Promise<DraftFileEntry[]> {
  const dir = path.join(articleDir, "drafts");
  const names = await fs.readdir(dir).catch((err) => {
    if (isEnoent(err)) return [];
    throw classify(err);
  });
  const entries: DraftFileEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".md") || name.startsWith(".") || /-alt-[\w-]+\.md$/i.test(name)) continue;
    const full = await resolveResourcePathAsync(articleDir, "drafts", name);
    const stat = await fs.stat(full).catch((err) => {
      if (isEnoent(err))
        throw new AppError("storage.conflict", "草稿列表在读取期间变化，请刷新后重试", {
          file: name,
        });
      throw classify(err);
    });
    if (!stat?.isFile()) continue;
    entries.push({ file: name, path: full, mtimeMs: stat.mtimeMs });
  }
  // 同一命名序列按实际序号排列，复制时改动的 mtime 不代表作者的选择。
  entries.sort((a, b) => b.file.localeCompare(a.file, "en", { numeric: true }));
  return entries;
}

const DraftPointer = obj({ file: str({ min: 1 }), digest: str({ min: 64, max: 64 }) });
const pointers = obj({
  active: DraftPointer,
  accepted: opt(DraftPointer),
  delivered: opt(DraftPointer),
});
const stateFile = (dir: string) => path.join(dir, "draft-state.json");

async function readVersion(entry: DraftFileEntry) {
  const text = await readTextIfExists(entry.path);
  if (text === undefined) throw new AppError("storage.conflict", "草稿列表已变动，请刷新");
  return { file: entry.file, digest: sha256(text), text };
}

async function resolveDrafts(articleDir: string) {
  const entries = await inventory(articleDir);
  const state = await readJson(stateFile(articleDir), pointers);
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  let active: DraftFileEntry | undefined;
  let selected: Awaited<ReturnType<typeof readVersion>> | undefined;
  if (state) {
    const current = isArticleLockedStatus(meta?.status)
      ? state.delivered
      : meta?.status === "已验收"
        ? state.accepted
        : state.active;
    if (!current || current.file !== state.active.file || current.digest !== state.active.digest)
      throw new AppError("storage.conflict", "验收或交稿版本与当前稿不一致，请核对备份");
    active = entries.find((e) => e.file === current.file);
    selected = active ? await readVersion(active) : undefined;
    if (!active || selected?.digest !== current.digest)
      throw new AppError(
        "storage.conflict",
        "当前草稿缺失或已在外部修改。请保留现场并核对选择 " + current.file,
      );
  } else if (entries.length > 1 || meta?.deliveredRevision) {
    // 旧版收据与验收质检已有正文版本；按内容精准匹配，不凭文件时间跨序列猜测。
    const receipts: string[] = [];
    if (isArticleLockedStatus(meta?.status)) {
      if (meta?.deliveredRevision) receipts.push(meta.deliveredRevision);
    } else if (meta?.status === "已验收") {
      if (meta.acceptedRevision && !meta.acceptedRevision.startsWith("snap-")) {
        receipts.push(meta.acceptedRevision);
      }
      const qaDraftRev = (
        await readJson(
          path.join(articleDir, "qa-report.json"),
          obj({ draftRevision: opt(str()) }, { strict: false }),
        )
      )?.draftRevision;
      if (qaDraftRev && !receipts.includes(qaDraftRev)) receipts.push(qaDraftRev);
    }
    for (const receipt of receipts) {
      let count = 0;
      let hit: DraftFileEntry | undefined;
      let hitVer: Awaited<ReturnType<typeof readVersion>> | undefined;
      for (const item of entries) {
        const version = await readVersion(item);
        if (contentRevision(version.text) !== receipt) continue;
        count++;
        if (!hit) {
          hit = item;
          hitVer = version;
        }
      }
      if (count > 1 && !isArticleLockedStatus(meta?.status)) return { entries, ambiguous: true };
      if (hit) {
        active = hit;
        selected = hitVer;
        break;
      }
    }
    if (receipts.length > 0 && !active && isArticleLockedStatus(meta?.status))
      throw new AppError("storage.conflict", "旧库缺少交稿时的草稿，请先恢复原文件");
    const series = new Set(
      entries.map((item) => /^(rev|draft)-\d+\.md$/.exec(item.file)?.[1] ?? "legacy"),
    );
    if (!active && (series.size > 1 || receipts.length > 0)) return { entries, ambiguous: true };
  }
  if (active) entries.unshift(...entries.splice(entries.indexOf(active), 1));
  return { entries, ambiguous: false, selected };
}
async function requireSelection(articleDir: string) {
  const resolution = await resolveDrafts(articleDir);
  if (resolution.ambiguous)
    throw new AppError(
      "storage.conflict",
      "旧稿库里有多组版本，不能凭文件时间猜测当前稿。请在正文页核对并选择。",
    );
  return resolution;
}
export async function listDraftFiles(articleDir: string) {
  return (await requireSelection(articleDir)).entries;
}
export async function legacyChoices(articleDir: string) {
  let entries: DraftFileEntry[];
  try {
    const res = await resolveDrafts(articleDir);
    if (!res.ambiguous) return [];
    entries = res.entries;
  } catch (err) {
    // 非已交稿文章在外部改稿导致 draft-state.json 摘要失配时，开放可选列表供作者显式接纳磁盘版本，避免死锁。
    if (!isAppError(err, "storage.conflict")) throw err;
    const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
    if (!meta || isArticleLockedStatus(meta.status)) return [];
    entries = await inventory(articleDir);
  }
  const choices = [];
  for (const item of entries) {
    const { file, digest, text } = await readVersion(item);
    choices.push({ file, digest, preview: text.slice(0, 150) + (text.length > 150 ? "…" : "") });
  }
  return choices;
}
export async function selectLegacyDraft(
  articleDir: string,
  selection: Infer<typeof DraftPointer>,
  lock: LockService,
  clock: Clock = systemClock,
) {
  return lock.write({ kind: "article", path: articleDir }, async () => {
    const metaFile = path.join(articleDir, "meta.json");
    const meta = await readJson(metaFile, ArticleMetaSchema);
    if (!meta || isArticleLockedStatus(meta.status))
      throw new AppError("gate.denied", "不可更改交稿版本");
    const selected = (await legacyChoices(articleDir)).find(
      (c) => c.file === selection.file && c.digest === selection.digest,
    );
    if (!selected) throw new AppError("storage.conflict", "草稿版本已变化，请重新选择");
    const active = DraftPointer(selection);
    const writes: IntentWrite[] = [
      await makeIntentWrite(stateFile(articleDir), JSON.stringify({ active }, null, 2)),
    ];
    if (meta.status === "已验收" || meta.status === "待验收") {
      const reset: ArticleMeta = {
        ...meta,
        status: "初稿待改",
        acceptedRevision: undefined,
        history: [...meta.history, { to: "初稿待改", at: clock.iso() }],
      };
      writes.push(await makeIntentWrite(metaFile, JSON.stringify(reset, null, 2)));
    }
    await commitIntent(
      path.join(articleDir, ".journal"),
      { id: "choose-draft", format: FORMAT_VERSION, writes, meta: { operation: "selectDraft" } },
      lock,
      { kind: "article", path: articleDir },
    );
    return { file: active.file };
  });
}

/** 两条写稿入口共用一个提交；正文、指针、质检和验收回退不会分属不同的日志。 */
export async function commitNewDraft(
  dir: string,
  meta: ArticleMeta,
  file: string,
  text: string,
  at: string,
  lock: LockService,
  qa?: { report: unknown; awaiting: boolean },
) {
  const draftPath = await resolveResourcePathAsync(dir, "drafts", file);
  const active = { file, digest: sha256(text) };
  const writes: IntentWrite[] = [{ path: draftPath, beforeHash: null, after: text }];
  if (qa)
    writes.push(
      await makeIntentWrite(path.join(dir, "qa-report.json"), JSON.stringify(qa.report, null, 2)),
    );
  const status =
    meta.status === "已验收"
      ? "初稿待改"
      : qa?.awaiting && (meta.status === "初稿待改" || meta.status === "验收退回")
        ? "待验收"
        : undefined;
  if (status) {
    assertArticleTransition(meta.status, status);
    const next: ArticleMeta = {
      ...meta,
      status,
      acceptedRevision: undefined,
      history: [...meta.history, { to: status, at }],
    };
    writes.push(await makeIntentWrite(path.join(dir, "meta.json"), JSON.stringify(next, null, 2)));
  }
  writes.push(await makeIntentWrite(stateFile(dir), JSON.stringify({ active }, null, 2)));
  await commitIntent(
    path.join(dir, ".journal"),
    { format: FORMAT_VERSION, id: "save-" + file, writes, meta: { operation: "saveDraft", file } },
    lock,
    { kind: "article", path: dir },
  );
  return draftPath;
}

export async function readLatestDraftFile(
  articleDir: string,
): Promise<{ file: string; path: string; text: string } | undefined> {
  const { entries, selected } = await requireSelection(articleDir);
  const latest = entries[0];
  if (!latest) return undefined;
  const text = selected?.text ?? (await readTextIfExists(latest.path));
  if (text === undefined)
    throw new AppError("storage.conflict", "草稿在读取期间已变化，请刷新后重试", {
      file: latest.file,
    });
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
          : to === "已验收" || to === "已发"
            ? meta.acceptedRevision
            : undefined;
    const next: ArticleMeta = {
      ...meta,
      status: to,
      acceptedRevision: nextAccepted,
      history: [...meta.history, { to, at: nowIso }],
    };
    const latest = to === "已验收" ? await readLatestDraftFile(articleDir) : undefined;
    if (latest) {
      const active = { file: latest.file, digest: sha256(latest.text) };
      await commitIntent(
        path.join(articleDir, ".journal"),
        {
          id: "accept-draft",
          format: FORMAT_VERSION,
          writes: [
            await makeIntentWrite(
              stateFile(articleDir),
              JSON.stringify({ active, accepted: active }, null, 2),
            ),
            await makeIntentWrite(metaFile, JSON.stringify(next, null, 2)),
          ],
          meta: { operation: "acceptDraft" },
        },
        lock,
        { kind: "article", path: articleDir },
      );
    } else await atomicWrite(metaFile, JSON.stringify(next, null, 2));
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
    const latest = await readLatestDraftFile(articleDir);
    const active = latest ? { file: latest.file, digest: sha256(latest.text) } : undefined;
    if (deliveredRevision && latest && contentRevision(latest.text) !== deliveredRevision)
      throw new AppError("storage.conflict", "交稿期间当前稿发生变化");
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
          ...(active
            ? [
                await makeIntentWrite(
                  stateFile(articleDir),
                  JSON.stringify({ active, accepted: active, delivered: active }, null, 2),
                ),
              ]
            : []),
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
