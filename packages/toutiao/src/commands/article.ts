import { systemClock, type Clock } from "@zhizhang/core/clock";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError, classify } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  contentRevision,
  mapFiles,
  isEnoent,
  readJson,
  readTextIfExists,
  resolveResourcePath,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { makeIntentWrite, replayIntents } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { commitNewDraft, selectLegacyDraft } from "../storage/articles.js";
export { legacyChoices } from "../storage/articles.js";
import { lit, num, obj, opt, str } from "@zhizhang/core/schema";
import {
  assertArticleTransition,
  ARTICLE_STATUSES,
  FIXED_DELIVERY_ENDING,
  isArticleLockedStatus,
  type ArticleStatus,
} from "../domain/status.js";
import { createRulesBridge, type LedgerMutateResult } from "../rules/bridge.js";
import { runLedgerAdd, runLedgerStatus } from "../rules/ledger-store.js";
import { GENRE_MODE, RULES_VERSION, localTodayYmd } from "../rules/constants.js";
import {
  ArticleMetaSchema,
  createArticle,
  readLatestDraftFile,
  registerSource,
  transitionArticleStatus,
  writeDeliverySheet,
  type ArticleMeta,
} from "../storage/articles.js";
import type { ArticleRowView } from "../view/rows.js";

export const CreateArticleReq = obj({
  root: str({ min: 1 }),
  id: opt(str({ min: 1 })),
  genre: str({ min: 1 }),
  driver: str({ min: 1 }),
  title: opt(str({ max: 200 })),
});

export const TransitionArticleReq = obj({
  articleDir: str({ min: 1 }),
  to: lit(...ARTICLE_STATUSES),
  expectedRevision: opt(str()),
});

export const DeliverArticleReq = obj({
  articleDir: str({ min: 1 }),
  title: str({ min: 1 }),
  body: str({ min: 1 }),
  expectedRevision: opt(str()),
  ledgerPath: opt(str({ min: 1 })),
  cardPath: opt(str({ min: 1 })),
  date: opt(str()),
});

export const RegisterSourceReq = obj({
  articleDir: str({ min: 1 }),
  sourceId: str({ min: 1 }),
  kind: lit("paste", "file", "classic"),
  content: str({ min: 1 }),
});

export async function createArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ articleDir: string; meta: ArticleMeta }> {
  const input = CreateArticleReq(rawInput);
  const id = input.id ?? `tt-${systemClock.now()}`;
  const articleDir = resolveResourcePath(input.root, id);
  const existingMeta = await fs.stat(path.join(articleDir, "meta.json")).then(
    () => true,
    (err) => {
      if (isEnoent(err)) return false;
      throw err;
    },
  );
  if (existingMeta) {
    throw new AppError("storage.conflict", `文章已存在：${id}`, { id });
  }
  const bridge = createRulesBridge();
  const limits = await bridge.limits();
  if (!limits.genres.includes(input.genre)) {
    throw new AppError("input.invalid", `不支持的体裁：${input.genre}`, {
      genre: input.genre,
      supported: limits.genres,
    });
  }
  if (!limits.drivers.includes(input.driver)) {
    throw new AppError("input.invalid", `不支持的主驱动：${input.driver}`, {
      driver: input.driver,
      supported: limits.drivers,
    });
  }
  const meta = await createArticle(
    articleDir,
    {
      id,
      genre: input.genre,
      driver: input.driver,
      title: input.title,
      rulesVersion: limits.rules_version,
      nowIso: systemClock.iso(),
    },
    lock,
  );
  return { articleDir, meta };
}

// 生成绑定元数据、标题、正文、来源、立项卡与质检报告的完整验收快照指纹。
async function acceptanceSnapshot(
  articleDir: string,
  draft: Awaited<ReturnType<typeof readDraftCommand>>,
) {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  if (!meta) throw new AppError("input.not_found", "未找到文章");
  const title = (draft.title || (await readArticleRowCommand(articleDir))?.title || "").trim();
  const sourceDir = await resolveResourcePathAsync(articleDir, "sources");
  const names = (await fs.readdir(sourceDir)).filter((name) => /\.(json|txt)$/i.test(name)).sort();
  const sources = await mapFiles(names, async (name) => {
    const file = await resolveResourcePathAsync(articleDir, "sources", name);
    return [name, sha256(await fs.readFile(file))];
  });
  const files = await Promise.all(
    ["card.json", "qa-report.json"].map(async (name) => {
      const raw = await readTextIfExists(await resolveResourcePathAsync(articleDir, name));
      return raw === undefined ? null : sha256(raw);
    }),
  );
  const revision =
    "snap-" +
    sha256(
      JSON.stringify([
        meta.id,
        meta.genre,
        meta.driver,
        meta.rulesVersion,
        RULES_VERSION,
        title,
        draft.file,
        draft.revision,
        sha256(draft.body),
        sources,
        files,
      ]),
    );
  return { title, revision };
}

async function checkDraft(
  articleDir: string,
  draft: Awaited<ReturnType<typeof readDraftCommand>>,
  lock: LockService,
  saveReport: boolean,
) {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  if (!meta) throw new AppError("input.not_found", "未找到文章");
  const title = draft.title || (await readArticleRowCommand(articleDir))?.title || "";
  const card = await resolveResourcePathAsync(articleDir, "card.json");
  const hasCard = (await readTextIfExists(card)) !== undefined;
  const bridge = createRulesBridge({ lock });
  if (hasCard) {
    const valid = await bridge.checkCard(card);
    if (!valid.ok) throw new AppError("input.invalid", valid.errors.join("、") || "立项卡无效");
    const info = await readJson(
      card,
      obj({ 主标题: opt(str()), 体裁: opt(str()), 主驱动: opt(str()) }, { strict: false }),
    );
    if (
      !info ||
      info.主标题?.trim() !== title.trim() ||
      info.体裁 !== meta.genre ||
      info.主驱动 !== meta.driver
    )
      throw new AppError("gate.denied", "请将立项卡标题、体裁和主驱动与稿件同步");
  } else if (!saveReport) throw new AppError("gate.denied", "正式交稿前请先建立立项卡");
  const qa = await bridge.qa({
    text: `# ${title}\n\n${draft.body.trim()}`,
    mode: GENRE_MODE[meta.genre] ?? "long",
    ...(hasCard ? { card } : {}),
    ledger: path.join(path.dirname(articleDir), "ledger.csv"),
    articleId: meta.id,
  });
  if (saveReport)
    await atomicWrite(
      path.join(articleDir, "qa-report.json"),
      JSON.stringify({ ...qa, draftRevision: draft.revision }, null, 2),
    );
  if (!qa.passed || qa.hard_gates.length)
    throw new AppError(
      "gate.denied",
      `质检未通过（${qa.overall} 分）。${[...qa.hard_gates, ...qa.fails.map((item) => item.message)].slice(0, 3).join("、")}`,
    );
}

export async function recoverArticleWrites(
  articleDir: string,
  lock: LockService = defaultLockService,
) {
  const ledger = await resolveResourcePathAsync(path.dirname(articleDir), "ledger.csv");
  return lock.write({ kind: "article", path: articleDir }, () =>
    lock.write({ kind: "ledger", path: ledger }, () =>
      replayIntents(path.join(articleDir, ".journal"), {
        allowedRoots: [articleDir],
        async allowExtraFile(intent, file) {
          if (intent.id !== "delivery" || intent.meta.operation !== "delivery" || file !== ledger)
            return false;
          const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
          const snapshot = await acceptanceSnapshot(articleDir, await readDraftCommand(articleDir));
          return (
            meta?.acceptedRevision === snapshot.revision &&
            intent.meta.acceptedRevision === snapshot.revision
          );
        },
      }),
    ),
  );
}

export async function guardDelivery(articleDir: string) {
  for (const dir of [".journal", ".journal/conflicts"]) {
    if ((await readTextIfExists(path.join(articleDir, dir, "delivery.json"))) !== undefined)
      throw new AppError("storage.conflict", "交稿仍有待处理记录，请在存储健康中核对后再操作");
  }
}

export async function transitionArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ status: ArticleStatus; meta: ArticleMeta }> {
  const input = TransitionArticleReq(rawInput);
  if (input.to === "已交稿") {
    throw new AppError("gate.denied", "请通过「生成交稿单」执行交稿，禁止直接流转到已交稿", {
      to: input.to,
    });
  }
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    await guardDelivery(input.articleDir);
    let acceptedRevision: string | null | undefined;
    if (input.to === "已验收") {
      const draft = await readDraftCommand(input.articleDir);
      if (!draft.body.trim()) throw new AppError("gate.denied", "请先保存草稿正文，再验收");
      assertRevisionMatch(input.expectedRevision, draft.revision, "验收时草稿已变化，请重新核对", {
        requireExpected: true,
      });
      await checkDraft(input.articleDir, draft, lock, true);
      acceptedRevision = (await acceptanceSnapshot(input.articleDir, draft)).revision;
    } else if (input.to === "已发") {
      if (input.expectedRevision) {
        const draft = await readDraftCommand(input.articleDir);
        assertRevisionMatch(
          input.expectedRevision,
          draft.revision,
          "文章版本已变化，请刷新后再标记已发",
        );
      }
      acceptedRevision = undefined;
    } else {
      acceptedRevision = null;
    }
    const meta = await transitionArticleStatus(
      input.articleDir,
      input.to,
      systemClock.iso(),
      lock,
      { acceptedRevision },
    );
    if (input.to === "已发") {
      const ledgerPath = path.join(path.dirname(input.articleDir), "ledger.csv");
      await runLedgerStatus({
        title: meta.chosenTitle?.trim() || meta.id,
        to: "已发",
        ledger: ledgerPath,
        articleId: meta.id,
        lock,
      }).catch(() => undefined);
    }
    return { status: meta.status, meta };
  });
}

/** The delivery sheet is a receipt, never a convenient alias for the latest draft. */
export async function readVerifiedDelivery(articleDir: string) {
  await guardDelivery(articleDir);
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema);
  if (!isArticleLockedStatus(meta?.status))
    throw new AppError("gate.denied", "这篇文章尚未交稿，请先验收并生成交稿单，或改为导出草稿。");
  const deliveryPath = await resolveResourcePathAsync(articleDir, "交稿单.md");
  const [raw, draft] = await Promise.all([
    readTextIfExists(deliveryPath),
    readDraftCommand(articleDir),
  ]);
  const title = meta?.chosenTitle?.trim();
  const body = draft.body.trim();
  if (
    !title ||
    !body ||
    !meta?.deliveredRevision ||
    draft.revision !== meta.deliveredRevision ||
    (draft.title && draft.title !== title)
  )
    throw new AppError("storage.conflict", "草稿或标题与交稿版本不一致，无法核验交稿单。");
  if (raw === undefined)
    throw new AppError("input.not_found", "交稿单缺失，请恢复交稿单或明确选择草稿导出。");
  const text = body.endsWith(FIXED_DELIVERY_ENDING) ? body : body + "\n\n" + FIXED_DELIVERY_ENDING;
  if (raw.replace(/\r\n?/g, "\n") !== ("# " + title + "\n\n" + text + "\n").replace(/\r\n?/g, "\n"))
    throw new AppError("storage.conflict", "交稿单与交稿时的标题或正文不一致，请先核对。");
  return { title, text, body, revision: draft.revision, deliveryPath };
}

export async function deliverArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ deliveryPath: string; status: ArticleStatus; ledger?: LedgerMutateResult }> {
  const input = DeliverArticleReq(rawInput);
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    await guardDelivery(input.articleDir);
    const nowIso = systemClock.iso();
    const meta = await readJson(path.join(input.articleDir, "meta.json"), ArticleMetaSchema);
    if (!meta) throw new AppError("input.not_found", "未找到文章");
    if (isArticleLockedStatus(meta.status)) {
      const saved = await readVerifiedDelivery(input.articleDir);
      assertRevisionMatch(
        input.expectedRevision,
        saved.revision,
        "交稿版本已变更，请刷新后核对。",
        { requireExpected: true },
      );
      if (input.title.trim() !== saved.title || input.body.trim() !== saved.body)
        throw new AppError("storage.conflict", "当前标题或正文与已交稿版本不一致。");
      return { deliveryPath: saved.deliveryPath, status: meta.status };
    }
    assertArticleTransition(meta.status, "已交稿");
    const draft = await readDraftCommand(input.articleDir);
    const latestRev = draft.revision;
    const snapshot = await acceptanceSnapshot(input.articleDir, draft);
    if (
      !draft.body.trim() ||
      !meta.acceptedRevision ||
      meta.acceptedRevision !== snapshot.revision
    ) {
      throw new AppError("storage.conflict", "稿件、来源或验收资料已变化，请回到待验收并重新核对");
    }
    assertRevisionMatch(input.expectedRevision, latestRev, "草稿版本已变更，请刷新后再交稿", {
      requireExpected: true,
    });
    const savedTitle = snapshot.title;
    if (input.title.trim() !== savedTitle?.trim() || input.body.trim() !== draft.body.trim()) {
      throw new AppError("storage.conflict", "交稿标题或正文与已验收草稿不一致，请先保存并验收");
    }
    const cardPath = await resolveResourcePathAsync(input.articleDir, "card.json");
    const ledgerPath = await resolveResourcePathAsync(path.dirname(input.articleDir), "ledger.csv");
    if (
      (input.cardPath && path.resolve(input.cardPath) !== cardPath) ||
      (input.ledgerPath && path.resolve(input.ledgerPath) !== ledgerPath)
    )
      throw new AppError("input.invalid", "交稿仅支持本篇立项卡和当前工作区台账");
    await checkDraft(input.articleDir, draft, lock, false);
    const deliveryPath = path.join(input.articleDir, "交稿单.md");
    const ledger = await runLedgerAdd({
      card: cardPath,
      ledger: ledgerPath,
      articleId: meta.id,
      status: "已交稿",
      date: input.date ?? localTodayYmd(),
      lock,
      async commitDelivery(csv) {
        const current = await acceptanceSnapshot(
          input.articleDir,
          await readDraftCommand(input.articleDir),
        );
        if (current.revision !== snapshot.revision)
          throw new AppError("storage.conflict", "交稿期间验收资料发生变化");
        await writeDeliverySheet(
          input.articleDir,
          snapshot.title,
          draft.body.trim(),
          nowIso,
          lock,
          latestRev,
          await makeIntentWrite(ledgerPath, csv),
        );
      },
    });
    if (!ledger.ok) throw new AppError("input.invalid", ledger.message || "台账写入失败");
    return { deliveryPath, status: "已交稿", ledger };
  });
}

export async function registerSourceCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ sourceId: string }> {
  const input = RegisterSourceReq(rawInput);
  await registerSource(
    input.articleDir,
    input.sourceId,
    input.kind,
    input.content,
    systemClock.iso(),
    lock,
  );
  return { sourceId: input.sourceId };
}

const CardTitlePreviewSchema = obj({ 主标题: opt(str()) }, { strict: false });
const QaScorePreviewSchema = obj({ overall: opt(num()) }, { strict: false });

export async function readArticleRowCommand(
  articleDir: string,
): Promise<ArticleRowView | undefined> {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema).catch(
    () => undefined,
  );
  if (!meta) return undefined;
  const [card, qa] = await Promise.all([
    meta.chosenTitle
      ? Promise.resolve(undefined)
      : readJson(path.join(articleDir, "card.json"), CardTitlePreviewSchema).catch(() => undefined),
    readJson(path.join(articleDir, "qa-report.json"), QaScorePreviewSchema).catch(() => undefined),
  ]);
  const title = meta.chosenTitle ?? (card?.主标题?.trim() || meta.id);
  const updatedAt = meta.history.at(-1)?.at ?? "";
  return {
    id: meta.id,
    title,
    genre: meta.genre,
    driver: meta.driver,
    status: meta.status,
    ...(typeof qa?.overall === "number" ? { qaScore: qa.overall } : {}),
    updatedAt,
  };
}

// 只复用书架预览。验收、交稿和单篇读取仍直接检查磁盘。
const previews = new Map<string, { stamp: string; row: ArticleRowView }>();
async function listPreview(dir: string) {
  const files = await Promise.all(
    ["meta.json", "card.json", "qa-report.json"].map(async (name) => {
      try {
        const st = await fs.stat(path.join(dir, name), { bigint: true });
        return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
      } catch (err) {
        return isEnoent(err) ? "missing" : undefined;
      }
    }),
  );
  if (files.includes(undefined)) return readArticleRowCommand(dir);
  const stamp = files.join("|");
  const cached = previews.get(dir);
  if (cached?.stamp === stamp) return { ...cached.row };
  const row = await readArticleRowCommand(dir);
  if (
    !row ||
    (files[2] !== "missing" && row.qaScore === undefined) ||
    (files[1] !== "missing" && row.title === row.id)
  ) {
    previews.delete(dir);
    return row;
  }
  if (!cached && previews.size >= 4096) {
    const first = previews.keys().next();
    if (!first.done) previews.delete(first.value);
  }
  previews.set(dir, { stamp, row: { ...row } });
  return row;
}

export async function listArticleRowsCommand(root: string): Promise<{ rows: ArticleRowView[] }> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((err) => {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", "无法读取文章目录，请核对存储位置后重试。");
  });
  const results = await mapFiles(
    entries.filter((entry) => entry.isDirectory()),
    (entry) => listPreview(path.resolve(root, entry.name)),
  );
  const rows = results.filter((row): row is ArticleRowView => row !== undefined);
  rows.sort(
    (a, b) =>
      ARTICLE_STATUSES.indexOf(a.status) - ARTICLE_STATUSES.indexOf(b.status) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  return { rows };
}

export async function readDraftCommand(
  articleDir: string,
): Promise<{ file: string; title: string; body: string; revision: string }> {
  const latest = await readLatestDraftFile(articleDir);
  if (!latest) return { file: "", title: "", body: "", revision: "" };
  const heading = /^# (.+)\r?\n(?:\r?\n)?/.exec(latest.text);
  return {
    file: latest.file,
    title: heading ? heading[1].trim() : "",
    body: (heading ? latest.text.slice(heading[0].length) : latest.text).trimEnd(),
    revision: contentRevision(latest.text),
  };
}

export const SaveDraftReq = obj({
  articleDir: str({ min: 1 }),
  title: opt(str({ max: 200 })),
  body: str({ min: 1, max: 400_000 }),
  revision: opt(str()),
});

export async function saveDraftCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ draftPath: string; revision: string; chars: number }> {
  const input = SaveDraftReq(rawInput);
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    await guardDelivery(input.articleDir);
    const metaFile = path.join(input.articleDir, "meta.json");
    const meta = await readJson(metaFile, ArticleMetaSchema);
    if (!meta) throw new AppError("input.not_found", "未找到文章");
    if (isArticleLockedStatus(meta.status)) {
      throw new AppError("gate.denied", "文章已交稿并锁定，禁止直接修改交稿前草稿", {
        status: meta.status,
      });
    }
    const latest = await readLatestDraftFile(input.articleDir);
    const latestRevision = latest ? contentRevision(latest.text) : "";
    assertRevisionMatch(input.revision, latestRevision, "草稿已有更新的版本，请刷新后再保存", {
      allowEmptyExpected: true,
      requireExpected: Boolean(latest),
    });
    if (!input.body.trim()) throw new AppError("input.invalid", "草稿正文不能为空");
    const text = `${input.title?.trim() ? `# ${input.title.trim()}\n\n` : ""}${input.body.trim()}\n`;
    const nextRevision = contentRevision(text);
    if (latest?.text === text)
      return {
        draftPath: latest.path,
        revision: latestRevision,
        chars: text.replace(/\s+/g, "").length,
      };
    const draftNames = await fs.readdir(path.join(input.articleDir, "drafts")).catch((err) => {
      if (isEnoent(err)) return [];
      throw classify(err);
    });
    const existing = draftNames.filter((n) => /^rev-\d{3,}\.md$/.test(n));
    const next = existing.reduce((max, n) => Math.max(max, Number.parseInt(n.slice(4), 10)), 0) + 1;
    const draftPath = await commitNewDraft(
      input.articleDir,
      meta,
      `rev-${String(next).padStart(3, "0")}.md`,
      text,
      systemClock.iso(),
      lock,
    );
    return {
      draftPath,
      revision: nextRevision,
      chars: text.replace(/\s+/g, "").length,
    };
  });
}

export async function chooseLegacyDraft(
  dir: string,
  file: string,
  digest: string,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
) {
  return lock.write({ kind: "article", path: dir }, async () => {
    await guardDelivery(dir);
    return selectLegacyDraft(dir, { file, digest }, lock, clock);
  });
}
